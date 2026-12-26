import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";
import {serializeSafeJSSnapshot} from "./snapshot/dump-format.js";
import type {RunSnapshot} from "./run.js";

it.each([
  {name: "first synchronous next", source: "function* work(){mark();yield 7}return work().next()"},
  {name: "subsequent synchronous next", source: "function* work(){yield 1;mark();yield 7}const g=work();g.next();return g.next()"},
  {name: "nested synchronous call", source: "function child(){mark();return 7}function* work(){yield child()}return work().next()"},
  {name: "sent value", source: "function* work(){const value=yield 1;mark();yield value}const g=work();g.next();return g.next(7)"},
  {name: "return through finally", source: "function* work(){try{yield 1}finally{mark()}}const g=work();g.next();return g.return(7)", expected: {value: 7, done: true}},
  {name: "throw into catch", source: "function* work(){try{yield 1}catch(error){mark();yield error}}const g=work();g.next();return g.throw(7)"},
  {name: "return interrupted by finally yield", source: "function* work(){try{yield 1}finally{mark();yield 3}}const g=work();g.next();return [g.return(7),g.next()]", expected: [{value: 3, done: false}, {value: 7, done: true}]},
  {name: "uncaught throw closes generator", source: "function* work(){mark();throw 7}const g=work();try{g.next()}catch(error){return [error,g.next()]}", expected: [7, {value: undefined, done: true}]},
  {name: "reentry", source: "function* work(){mark();try{g.next()}catch(error){yield error instanceof TypeError?7:0}}const g=work();return g.next()"},
  {name: "object identity", source: "function* work(){mark();yield read()===g&&g.extra.value===7?7:0}const g=work();g.extra={value:7};const read=()=>g;return g.next()"},
  {name: "completed loop", source: "function* work(){let sum=0;for(let i=0;i<100;i++)sum+=i;mark();yield sum}return work().next()", expected: {value: 4950, done: false}, maxSteps: 300},
])("restores an executing generator body: $name", async ({source, expected = {value: 7, done: false}, maxSteps}) => {
  let reached!: () => void;
  const ready = new Promise<void>(resolve => { reached = resolve; });
  const original = run(source, {bindings: {mark: declareHostOperation(() => reached(), "re-issue")}});
  await Promise.race([ready, original.then(() => { throw new Error("Completed before generator checkpoint"); })]);
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: expected});
  }
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, budget: maxSteps === undefined ? undefined : new Budget({maxSteps}), bindings: {mark: declareHostOperation(() => {
      throw new Error("Completed generator effect repeated");
    }, "re-issue")}})).toMatchObject({ok: true, returnValue: expected});
  }
});

it.each([false, true])("retains the generator's defining realm with a borrowed method: %s", async borrowed => {
  const owner = await run("function* work(mark){mark();yield {n:7}}work.expectedPrototype=Object.prototype;return work");
  expect(owner.ok).toBe(true);
  const source = `const g=foreign(mark);${borrowed ? "g.next=(function* other(){})().next;" : ""}const result=g.next();const completed=g.next();return [Object.getPrototypeOf(result.value)===foreign.expectedPrototype,result.value.n,Object.getPrototypeOf(result)===foreign.expectedPrototype,Object.getPrototypeOf(completed)===${borrowed ? "Object.prototype" : "foreign.expectedPrototype"}]`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => { reached = resolve; });
  const original = run(source, {bindings: {foreign: owner.returnValue, mark: declareHostOperation(() => reached(), "re-issue")}});
  await ready;
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: [true, 7, true, true]});
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {
    throw new Error("Foreign generator body repeated");
  }, "re-issue")}})).toMatchObject({ok: true, returnValue: [true, 7, true, true]});
});

it("captures a restored generator again during its next invocation", async () => {
  const source = "function* work(){mark(1);yield 3;mark(2);yield 7}const g=work();return [g.next(),g.next()]";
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

it("restores every scheduled checkpoint through next, return, and finally", async () => {
  const source = "function* work(){try{yield 1;yield 2}finally{const x=3;yield x}}const g=work();return [g.next(),g.return(7),g.next()]";
  const expected = [{value: 1, done: false}, {value: 3, done: false}, {value: 7, done: true}];
  const snapshots: RunSnapshot[] = [];
  let ticks = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => ++ticks);
  try {
    expect(await run(source, {snapshotIntervalMs: 1, snapshotBackend: {
      async read() { return undefined; },
      async write(snapshot) { snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot))); },
      async delete() {}
    }})).toMatchObject({ok: true, returnValue: expected});
  } finally { clock.mockRestore(); }
  expect(snapshots.some(snapshot => Object.values(snapshot.heap ?? {}).some((node: any) =>
    node.kind === "guest-generator" && node.checkpoint && !node.asyncFunction && !node.syncFrame))).toBe(true);
  for (const snapshot of snapshots)
    expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: expected});
});
