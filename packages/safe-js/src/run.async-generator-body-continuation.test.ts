import {getEventListeners} from "node:events";
import {expect, it, vi} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";
import {serializeSafeJSSnapshot} from "./snapshot/dump-format.js";
import type {RunSnapshot} from "./run.js";

it.each([false, true])("releases restored async generator checkpoint signal listeners (tail=%s)", async tail => {
  const source = `async function* work(){${tail ? "await 0;" : ""}mark();let x=1}return await work().next()`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const bindings = {mark: declareHostOperation(() => reached(), "re-issue")};
  const original = run(source, {bindings});
  await ready;
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: {value: undefined, done: true}});
  }
  const controller = new AbortController();
  expect(await run(source, {snapshot, bindings, signal: controller.signal}))
    .toMatchObject({ok: true, returnValue: {value: undefined, done: true}});
  expect(getEventListeners(controller.signal, "abort")).toEqual([]);
});

it("rejects an await handler for a checkpointed async generator", async () => {
  const source = "async function* work(){await 0;mark();yield 7}return await work().next()";
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const bindings = {mark: declareHostOperation(() => reached(), "re-issue")};
  const original = run(source, {bindings});
  await ready;
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: {value: 7, done: false}});
  }
  const entries = Object.entries(snapshot.heap) as [string, any][];
  const [id, driver] = entries.find(([, node]) => node.kind === "async-generator-driver")!;
  expect(snapshot.heap[driver.generator.id].checkpoint).toBe(true);
  snapshot.heap[String(Math.max(...entries.map(([key]) => Number(key))) + 1)] = {
    kind: "async-generator-handler", driver: {kind: "ref", id: Number(id)},
    owner: driver.requests[0].capability.promise, generation: driver.generation, action: "fulfilled",
    state: {properties: {properties: [], extensible: true}}
  };
  await expect(run(source, {snapshot, bindings})).rejects.toThrow("Checkpoint frame has an active await reaction");
});

it.each([
  {name: "async prefix", source: "async function* work(){mark();yield 7}return await work().next()"},
  {name: "async tail", source: "async function* work(){await Promise.resolve();mark();yield 7}return await work().next()"},
  {name: "subsequent async next", source: "async function* work(){yield 1;mark();yield 7}const g=work();await g.next();return await g.next()"},
  {name: "nested ordinary call", source: "function inner(){mark();return 7}async function* work(){await 0;yield inner()}return await work().next()"},
  {name: "nested synchronous generator", source: "function* inner(){mark();yield 7}async function* work(){await 0;yield inner().next().value}return await work().next()"},
  {name: "sent value", source: "async function* work(){const value=yield 1;mark();yield value}const g=work();await g.next();return await g.next(7)"},
  {name: "throw into catch", source: "async function* work(){try{yield 1}catch(error){mark();yield error}}const g=work();await g.next();return await g.throw(7)"},
  {name: "return through finally", source: "async function* work(){try{yield 1}finally{mark();yield 3}}const g=work();await g.next();return [await g.return(7),await g.next()]", expected: [{value: 3, done: false}, {value: 7, done: true}]},
  {name: "return before yield", source: "async function* work(){mark();return 7}return await work().next()", expected: {value: 7, done: true}},
  {name: "uncaught throw", source: "async function* work(){mark();throw 7}const g=work();try{await g.next()}catch(error){return [error,await g.next()]}", expected: [7, {value: undefined, done: true}]},
  {name: "queued requests after await", source: "async function* work(){await 0;mark();yield 1;yield 2;return 3}const g=work();return await Promise.all([g.next(),g.next(),g.next()])", expected: [{value: 1, done: false}, {value: 2, done: false}, {value: 3, done: true}]},
  {name: "queued next request", source: "async function* work(){yield 1;mark();yield 2}const g=work();return await Promise.all([g.next(),g.next()])", expected: [{value: 1, done: false}, {value: 2, done: false}]},
  {name: "reentrant request stays queued", source: "let pending;async function* work(){mark();pending=g.next();yield 1;yield 2}const g=work();return [await g.next(),await pending]", expected: [{value: 1, done: false}, {value: 2, done: false}]},
])("restores an executing async generator body: $name", async ({source, expected = {value: 7, done: false}}) => {
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => reached(), "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Completed before generator checkpoint");})]);
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: expected});
  }
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {
      throw new Error("Completed generator effect repeated");
    }, "re-issue")}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it.each([false, true])("preserves foreign async generator result realms with a borrowed method: %s", async borrowed => {
  const owner = await run("async function* work(mark){mark();yield 7;return 8}work.expectedPrototype=Object.prototype;return work");
  expect(owner.ok).toBe(true);
  const source = `const g=foreign(mark);${borrowed ? "g.next=(async function* other(){})().next;" : ""}const first=await g.next();const second=await g.next();const third=await g.next();return [first.value,second.value,Object.getPrototypeOf(first)===foreign.expectedPrototype,Object.getPrototypeOf(second)===foreign.expectedPrototype,Object.getPrototypeOf(third)===${borrowed ? "Object.prototype" : "foreign.expectedPrototype"}]`;
  const expected = [7, 8, true, true, true];
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {foreign: owner.returnValue, mark: declareHostOperation(() => reached(), "re-issue")}});
  await ready;
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: expected});
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {
    throw new Error("Foreign generator body repeated");
  }, "re-issue")}})).toMatchObject({ok: true, returnValue: expected});
});

it("captures a restored async generator again during its next invocation", async () => {
  const source = "async function* work(){await 0;mark(1);yield 3;mark(2);yield 7}const g=work();return [await g.next(),await g.next()]";
  const expected = [{value: 3, done: false}, {value: 7, done: false}];
  let snapshot;
  for (const stage of [1, 2]) {
    let reached!: () => void;
    const ready = new Promise<void>(resolve => {reached = resolve;});
    const active = run(source, {snapshot, bindings: {mark: declareHostOperation((value: number) => {
      if (value < stage) throw new Error("Completed generator effect repeated");
      if (value === stage) reached();
    }, "re-issue")}});
    await Promise.race([ready, active.then(() => {throw new Error("Completed before generator checkpoint");})]);
    try {
      await active.pause();
      snapshot = JSON.parse(await dump(active));
    } finally {
      active.resume();
      expect(await active).toMatchObject({ok: true, returnValue: expected});
    }
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {
    throw new Error("Completed generator effect repeated");
  }, "re-issue")}})).toMatchObject({ok: true, returnValue: expected});
});

it("restores every scheduled async generator body checkpoint", async () => {
  const source = "async function* work(){await 0;try{yield 1;yield 2}finally{const x=3;yield x}}const g=work();return [await g.next(),await g.return(7),await g.next()]";
  const expected = [{value: 1, done: false}, {value: 3, done: false}, {value: 7, done: true}];
  const snapshots: RunSnapshot[] = [];
  let ticks = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => ++ticks);
  try {
    expect(await run(source, {snapshotIntervalMs: 1, snapshotBackend: {
      async read() {return undefined;},
      async write(snapshot) {snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
      async delete() {}
    }})).toMatchObject({ok: true, returnValue: expected});
  } finally {clock.mockRestore();}
  expect(snapshots.some(snapshot => Object.values(snapshot.heap ?? {}).some((node: any) =>
    node.kind === "guest-generator" && node.checkpoint && node.async && !node.asyncFunction))).toBe(true);
  for (const snapshot of snapshots)
    expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: expected});
});

it.each([false, true])("keeps cancellation catchable across an async generator checkpoint (tail=%s)", async tail => {
  const source = `const events=[];async function* work(){try{${tail ? "await 0;" : ""}mark();await wait();yield 7}catch(error){return 'inner:'+error.message}finally{events.push('finally')}}try{return await work().next()}catch(error){return ['outer:'+error.message,events]}`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const controller = new AbortController();
  const bindings = {mark: declareHostOperation(() => reached(), "re-issue"), wait: declareHostOperation(() => new Promise(() => {}), "re-issue")};
  const original = run(source, {bindings, signal: controller.signal});
  const outcome = original.then(({ok, returnValue}) => ({ok, returnValue}), error => ({rejected: String(error)}));
  await ready;
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    controller.abort(new Error("stop"));
    original.resume();
  }
  const restoredController = new AbortController();
  restoredController.abort(new Error("stop"));
  const restored = await run(source, {snapshot, bindings, signal: restoredController.signal})
    .then(({ok, returnValue}) => ({ok, returnValue}), error => ({rejected: String(error)}));
  expect(await outcome).toEqual({ok: true, returnValue: ["outer:stop", ["finally"]]});
  expect(restored).toEqual({ok: true, returnValue: ["outer:stop", ["finally"]]});
});
