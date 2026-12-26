import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";

import {serializeSafeJSSnapshot} from "./snapshot/dump-format.js";
import type {RunSnapshot} from "./run.js";

it.each([
  {name: "for-of generator next", source: "function* work(){mark();yield 7}for(const value of work())return value"},
  {name: "for-await generator prefix", source: "async function* work(){mark();yield 7}for await(const value of work())return value"},
  {name: "for-await synchronous generator", source: "function* work(){mark();yield 7}for await(const value of work())return value"},
  {name: "ordinary next method", source: "const iterator={next(){mark();return {value:7,done:false}},[Symbol.iterator](){return this}};for(const value of iterator)return value"},
  {name: "async next method", source: "const iterator={async next(){mark();return {value:7,done:false}},[Symbol.asyncIterator](){return this}};for await(const value of iterator)return value"},
  {name: "second generator iteration", source: "function* work(){yield 1;mark();yield 7}let result;for(const value of work())result=value;return result"},
  {name: "nested ordinary helper", source: "function helper(){mark();return 7}const iterator={next(){return {value:helper(),done:false}},[Symbol.iterator](){return this}};for(const value of iterator)return value"},
  {name: "nested iterator", source: "function* inner(){mark();yield 7}function* outer(){for(const value of inner())yield value}for(const value of outer())return value"},
  {name: "throw from sync generator", source: "function* work(){mark();throw 7}try{for(const value of work())return 0}catch(error){return error}"},
  {name: "throw through sync adapter", source: "function* work(){mark();throw 7}try{for await(const value of work())return 0}catch(error){return error}"},
  {name: "async prefix followed by await", source: "const iterator={async next(){mark();await 0;return {value:7,done:false}},[Symbol.asyncIterator](){return this}};for await(const value of iterator)return value"},
  {name: "result getters after next", source: "function* work(){mark();yield 7}const generator=work();const iterator={next(){const item=generator.next();return {get done(){return item.done},get value(){return item.value}}},[Symbol.iterator](){return this}};for(const value of iterator)return value"},
  {name: "next getter read once", source: "let reads=0;const iterator={get next(){reads++;return function(){mark();return {value:7,done:false}}},[Symbol.iterator](){return this}};for(const value of iterator)return reads===1?value:0"},
])("retains the iterator caller at $name", async ({source}) => {
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => reached(), "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Completed before iterator checkpoint");})]);
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: 7});
  }
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Completed iterator work repeated");}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: 7});
  }
});

// Every saved CPU boundary must retain both the active operation and loop cursor.
it.each(["", "async "])("restores every scheduled %siterator checkpoint", async prefix => {
  const source = `${prefix}function* work(){yield 1;yield 2;yield 4}let result=0;for ${prefix ? "await " : ""}(const value of work())result+=value;return result`;
  const snapshots: RunSnapshot[] = [];
  let ticks = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => ++ticks);
  try {
    expect(await run(source, {snapshotIntervalMs: 1, snapshotBackend: {
      async read() {return undefined;},
      async write(snapshot) {snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
      async delete() {}
    }})).toMatchObject({ok: true, returnValue: 7});
  } finally {clock.mockRestore();}
  expect(snapshots.some(snapshot => Object.values(snapshot.heap ?? {}).some((node: any) =>
    Object.values(node.expressionStates ?? {}).some((state: any) => state.kind === "for-of-iterator" && state.call)))).toBe(true);
  for (const snapshot of snapshots)
    expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: 7});
});

it.each(["", "async "])("captures the restored %siterator on a later iteration", async prefix => {
  const source = `${prefix}function* work(){mark(1);yield 3;mark(2);yield 4}let sum=0;for ${prefix ? "await " : ""}(const value of work())sum+=value;return sum`;
  let snapshot;
  for (const stage of [1, 2]) {
    let reached!: () => void;
    const ready = new Promise<void>(resolve => {reached = resolve;});
    const active = run(source, {snapshot, bindings: {mark: declareHostOperation((value: number) => {
      if (value < stage) throw new Error("Completed iterator work repeated");
      if (value === stage) reached();
    }, "re-issue")}});
    await Promise.race([ready, active.then(() => {throw new Error("Completed before iterator checkpoint");})]);
    try {
      await active.pause();
      snapshot = JSON.parse(await dump(active));
    } finally {
      active.resume();
      expect(await active).toMatchObject({ok: true, returnValue: 7});
    }
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {
    throw new Error("Completed iterator work repeated");
  }, "re-issue")}})).toMatchObject({ok: true, returnValue: 7});
});

it("retains next's local data and resumes within the remaining step budget", async () => {
  const source = 'const iterator={next(){let sum=0;for(let i=0;i<1000;i++)sum+=i;const data="x".repeat(8000);mark();return {value:[sum,data.length],done:false}},[Symbol.iterator](){return this}};for(const value of iterator)return value';
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const bindings = {mark: declareHostOperation(() => reached(), "re-issue")};
  const original = run(source, {bindings});
  await ready;
  let snapshot;
  try {await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: [499500, 8000]});}
  expect(await run(source, {snapshot, bindings, budget: new Budget({maxSteps: 100})})).toMatchObject({ok: true, returnValue: [499500, 8000]});
  await expect(run(source, {snapshot, bindings, budget: new Budget({dataSize: 7000})})).rejects.toMatchObject({code: "budgetExceeded"});
});

it("requires a single iterator caller with matching operation and receiver", async () => {
  const source = 'const iterator={next(){mark();return {value:7,done:false}},[Symbol.iterator](){return this}};for(const value of iterator)return value';
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => reached(), "re-issue")}});
  await ready;
  let snapshot;
  try {await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: 7});}
  const {restore} = await import("./restore.js");
  const mutations = [
    (state: any) => {state.awaitState = {kind: "result"};},
    (state: any) => {state.phase = "body";},
    (state: any) => {state.call.thisValue = state.call.args;},
    (state: any) => {state.call.callee = state.call.thisValue;},
    (state: any) => {delete state.call.frame;},
    (state: any, changed: any) => {changed.bindings.leaked = state.call.frame;},
    (state: any, changed: any) => {
      const child = changed.heap[state.call.frame.id];
      child.expressionStates = {1: structuredClone(state)};
    }
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(snapshot);
    const owner = Object.values(changed.heap).find((node: any) => Object.values(node.expressionStates ?? {}).some((state: any) => state.call)) as any;
    const state = Object.values(owner.expressionStates).find((state: any) => state.call) as any;
    mutate(state, changed);
    expect(() => restore(changed, {source})).toThrow();
  }
});

it.each(["", "async "])("preserves the defining realm of a %siterator body", async prefix => {
  const owner = await run(`${prefix}function* work(mark){mark();yield Object.prototype}work.expected=Object.prototype;return work`);
  const source = `for ${prefix ? "await " : ""}(const value of foreign(mark))return value===foreign.expected`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {foreign: owner.returnValue, mark: declareHostOperation(() => reached(), "re-issue")}});
  await ready;
  let snapshot;
  try {await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: true});}
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Repeated foreign iterator");}, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: true});
});

it("transitions an async next call from a CPU checkpoint to a host wait", async () => {
  const source = 'const iterator={async next(){mark();return {value:await wait(),done:false}},[Symbol.asyncIterator](){return this}};for await(const value of iterator)return value';
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {
    mark: declareHostOperation(() => reached(), "re-issue"), wait: declareHostOperation(() => 7, "re-issue")
  }});
  await ready;
  let snapshot;
  try {await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: 7});}
  let finish!: (value: number) => void;
  const restored = run(source, {snapshot, bindings: {
    mark: declareHostOperation(() => {throw new Error("Repeated completed next prefix");}, "re-issue"),
    wait: declareHostOperation(() => new Promise<number>(resolve => {finish = resolve;}), "re-issue")
  }});
  try {snapshot = JSON.parse(await dump(restored));}
  finally {finish(7);expect(await restored).toMatchObject({ok: true, returnValue: 7});}
  expect(await run(source, {snapshot, bindings: {
    mark: declareHostOperation(() => {throw new Error("Repeated completed next prefix");}, "re-issue"),
    wait: declareHostOperation(() => 7, "re-issue")
  }})).toMatchObject({ok: true, returnValue: 7});
});

it.each([false, true])("keeps cancellation behavior through the iterator checkpoint (adapter=%s)", async adapter => {
  const source = `const events=[];${adapter ? "" : "async "}function* work(){try{mark();${adapter ? "yield wait()" : "yield await wait()"}}finally{events.push('finally')}}try{for await(const value of work())return value}catch(error){return [error.message,events]}`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const controller = new AbortController();
  const bindings = {mark: declareHostOperation(() => reached(), "re-issue"), wait: declareHostOperation(() => new Promise(() => {}), "re-issue")};
  const original = run(source, {bindings, signal: controller.signal});
  const outcome = original.then(({ok, returnValue}) => ({ok, returnValue}));
  await ready;
  let snapshot;
  try {await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {controller.abort(new Error("stop"));original.resume();}
  const restoredController = new AbortController();
  restoredController.abort(new Error("stop"));
  const restored = await run(source, {snapshot, bindings, signal: restoredController.signal});
  expect(await outcome).toEqual({ok: true, returnValue: ["stop", ["finally"]]});
  expect(restored).toMatchObject({ok: true, returnValue: ["stop", ["finally"]]});
});

it.each(["done", "value"])("keeps the %s getter outside the saved operation call", async property => {
  const source = `const iterator={next(){return {get ${property}(){mark();return ${property === "done" ? "false" : "7"}},${property === "done" ? "value:7" : "done:false"}}},[Symbol.iterator](){return this}};for(const value of iterator)return value`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => reached(), "re-issue")}});
  await ready;
  try {
    await original.pause();
    await expect(dump(original)).rejects.toThrow(/Cannot snapshot an active async function/);
  } finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: 7});}
});

it.each(["", "async "].flatMap(prefix => ["return", "throw"].map(method => ({prefix, method}))))(
  "resumes a $prefix generator with $method installed as next", async ({prefix, method}) => {
    const source = `${prefix}function* work(){try{yield 1}${method === "throw" ? "catch(e)" : "finally"}{mark();yield 7}}const g=work();${prefix ? "await " : ""}g.next();g.next=g.${method};for ${prefix ? "await " : ""}(const value of g)return value`;
    let reached!: () => void;
    const ready = new Promise<void>(resolve => {reached = resolve;});
    const original = run(source, {bindings: {mark: declareHostOperation(() => reached(), "re-issue")}});
    await ready;
    let snapshot;
    try {await original.pause();snapshot = JSON.parse(await dump(original));}
    finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: 7});}
    expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Repeated iterator operation");}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: 7});
  });

it("preserves the loop's empty argument list through next parameter initialization", async () => {
  const source = 'const iterator={next(x=(mark(),7),y=10){return {value:[x,y],done:false}},[Symbol.iterator](){return this}};for(const value of iterator)return value';
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => reached(), "re-issue")}});
  await ready;
  let snapshot;
  try {await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {original.resume();expect(await original).toMatchObject({ok: true, returnValue: [7, 10]});}
  const {restore} = await import("./restore.js");
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Repeated parameter initialization");}, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: [7, 10]});
  const owner = Object.values(snapshot.heap).find((node: any) => Object.values(node.expressionStates ?? {}).some((state: any) => state.call)) as any;
  const state = Object.values(owner.expressionStates).find((state: any) => state.call) as any;
  snapshot.heap[state.call.args.id].items = [{kind: "undefined"}, 999];
  expect(() => restore(snapshot, {source})).toThrow(/iterator call arguments/i);
});
