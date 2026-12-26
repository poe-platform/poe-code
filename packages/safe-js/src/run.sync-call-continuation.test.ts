import {expect, it, vi} from "vitest";
import {serializeSafeJSSnapshot} from "./dump.js";
import type {RunSnapshot} from "./run.js";
import {Budget, declareHostOperation, dump, run} from "./index.js";

it("resumes a paused ordinary function without repeating its completed loop", async () => {
  const source=`function work(){let total=0;for(let i=0;i<1000;i++)total+=i;mark();return total+7}return work();`;
  let entered!: ()=>void;
  const ready=new Promise<void>(resolve=>{entered=resolve;});
  const original=run(source,{bindings:{mark:declareHostOperation(()=>entered(),"re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {
    expect(original.executionState).toBe("paused");
    snapshot=JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok:true,returnValue:499507});
  }
  expect(await run(source,{snapshot,budget:new Budget({maxSteps:500}),bindings:{
    mark:declareHostOperation(()=>{throw new Error("Completed host call was repeated");},"re-issue")
  }})).toMatchObject({ok:true,returnValue:499507});
});

it.each([
  {name: "dynamic function and mapped arguments", source: `
    const work=Function("mark","value","mark();arguments[1]++;return [value,arguments[1],this===globalThis]");
    return work(mark,7);`, expected: [8,8,true]},
  {name: "private and super method environment", source: `
    class Base{get value(){return 3}}class Child extends Base{#n=4;work(){mark();return super.value+this.#n}}
    return new Child().work();`, expected: 7},
  {name: "nested caller and arguments", source: `
    let effects=0;
    function inner(x){mark();return x+effects}
    function outer(x){effects++;return 10+inner(x)}
    return [outer(++effects),effects];`, expected: [13, 2]},
  {name: "method receiver", source: `
    const object={value:7,work(add){mark();return this.value+add}};
    return object.work(5);`, expected: 12},
  {name: "recursive frames", source: `
    function f(n){if(n===0){mark();return 1}return n+f(n-1)}
    return f(4);`, expected: 11},
  {name: "concise arrow caller", source: `
    function work(){mark();return 7}const outer=()=>work()+2;return outer();`, expected: 9},
  {name: "catch and finally in both frames", source: `
    const events=[];
    function inner(){try{mark();throw new TypeError("bad")}finally{events.push("inner")}}
    function outer(){try{return inner()}catch(e){events.push(e.name);return 9}finally{events.push("outer")}}
    return [outer(),events];`, expected: [9, ["inner", "TypeError", "outer"]]},
  {name: "promise identity", source: `
    const promise=Promise.resolve(7);function work(){mark();return promise}
    return work()===promise;`, expected: true},
  {name: "unassimilated thenable", source: `
    let reads=0;const value={get then(){reads++;throw 7}};
    function work(){mark();return value}return [work()===value,reads];`, expected: [true, 0]},
  {name: "closure and parameter identity", source: `
    let count=0;function work(value=++count){const read=()=>value;mark();value++;return read}
    const read=work();return [read(),count];`, expected: [2, 1]},
  {name: "retained regular expression", source: `
    function work(){const re=/a+/g;re.exec("aaa");mark();return [re.lastIndex,re.test("baaa")]}
    return work();`, expected: [3, true]},
])("preserves $name through a synchronous call checkpoint", async ({source, expected}) => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: expected});
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {
      mark: declareHostOperation(() => {throw new Error("Completed call repeated");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("saves a restored synchronous call at its next checkpoint", async () => {
  const source = `function work(){let n=1;mark(1);n+=2;mark(2);return n+4}return 10+work();`;
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation((n: number) => {if(n===1)entered();}, "re-issue")}});
  await ready;
  await original.pause();
  const first = JSON.parse(await dump(original));
  original.resume();
  expect(await original).toMatchObject({ok: true, returnValue: 17});
  ready = new Promise<void>(resolve => {entered = resolve;});
  const resumed = run(source, {snapshot: first, bindings: {mark: declareHostOperation((n: number) => {
    expect(n).toBe(2); entered();
  }, "re-issue")}});
  await ready;
  await resumed.pause();
  const second = JSON.parse(await dump(resumed));
  resumed.resume();
  expect(await resumed).toMatchObject({ok: true, returnValue: 17});
  expect(await run(source, {snapshot: second, budget: new Budget({maxSteps: 50}), bindings: {
    mark: declareHostOperation(() => {throw new Error("Completed call repeated");}, "re-issue")
  }})).toMatchObject({ok: true, returnValue: 17});
});

it.each([
  {name: "loop scopes and captured cells", source: `function work(){const f=[];for(let i=0;i<3;i++){f.push(()=>i)}return f[0]()+f[1]()+f[2]()}return work()`, expected: 3},
  {name: "pending finally return", source: `function work(){let n=1;try{return n+3}finally{n++;n++}}return work()`, expected: 4},
  {name: "partial nested call", source: `let effects=0;function inner(x){effects++;return x+effects}function work(){return inner(++effects)+inner(++effects)}return [work(),effects]`, expected: [10,4]},
])("restores every scheduled function checkpoint in $name", async ({source, expected}) => {
  let time = 0;
  const now = vi.spyOn(Date, "now").mockImplementation(() => ++time);
  const snapshots: RunSnapshot[] = [];
  try {
    expect(await run(source, {snapshotIntervalMs: 1, snapshotBackend: {
      async read() {return undefined;},
      async write(snapshot) {snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
      async remove() {}
    }})).toMatchObject({ok: true, returnValue: expected});
  } finally {now.mockRestore();}
  const frames = snapshots.filter(snapshot => Object.values(snapshot.heap ?? {}).some(value => (value as {syncFrame?: true}).syncFrame));
  expect(frames.length).toBeGreaterThan(1);
  for (const snapshot of frames) {
    const bytes = JSON.stringify(snapshot);
    expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: expected});
    expect(JSON.stringify(snapshot)).toBe(bytes);
  }
});

it("preserves the active guest stack after restoring a synchronous call", async () => {
  const source = `function inner(){mark();return new Error("trace").stack}function outer(){return inner()}return outer()`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await ready;
  await original.pause();
  const snapshot = JSON.parse(await dump(original));
  original.resume();
  const result = await original;
  const restored = await run(source, {snapshot, bindings: {mark: declareHostOperation(() => undefined, "re-issue")}});
  expect(result.ok).toBe(true);
  expect(restored).toMatchObject({ok: true, returnValue: result.ok ? result.returnValue : undefined});
});

it.each(["ancestor call", "different callee", "different lexical scope"])("rejects a child frame attached to %s", async change => {
  const source = `function pass(value){return value}function work(){mark();return 7}return pass(work());`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const bindings = {mark: declareHostOperation(() => entered(), "re-issue")};
  const original = run(source, {bindings});
  await ready;
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: 7});
  const root = Object.values(snapshot.heap).find((value: any) => value.executionRoot?.checkpoint) as any;
  const calls = Object.values(root.expressionStates) as any[];
  const active = calls.find(value => value.frame !== undefined);
  const parent = calls.find(value => value.kind === "call" && value.frame === undefined);
  if (change === "ancestor call") parent.frame = active.frame;
  else if (change === "different callee") active.callee = parent.callee;
  else snapshot.heap[active.frame.id].closureScope = snapshot.heap[active.frame.id].scope;
  await expect(run(source, {snapshot, bindings})).rejects.toThrow(/call frame|call continuation/i);
});

it("rejects a cycle in saved synchronous callers", async () => {
  const source = `function work(n){if(n)return work(n-1);mark();return 7}return work(2);`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const bindings = {mark: declareHostOperation(() => entered(), "re-issue")};
  const original = run(source, {bindings});
  await ready;
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: 7});
  const callers = Object.entries(snapshot.heap).filter(([,value]: [string, any]) => value.syncFrame !== undefined &&
    Object.values(value.expressionStates ?? {}).some((call: any) => call.frame !== undefined)) as Array<[string, any]>;
  const [id, frame] = callers[0];
  const call = Object.values(frame.expressionStates).find((call: any) => call.frame !== undefined) as any;
  call.frame = {kind: "ref", id: Number(id)};
  const {restore} = await import("./restore.js");
  expect(() => restore(snapshot, {source})).toThrow(/synchronous call frame/i);
});

it("rejects a restored call stack over its budget and leaves the budget reusable", async () => {
  const source = `function work(n){if(n)return work(n-1);mark();return 7}return work(30);`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const bindings = {mark: declareHostOperation(() => entered(), "re-issue")};
  const original = run(source, {bindings});
  await ready;
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: 7});
  const budget = new Budget({maxCallDepth: 20});
  await expect(run(source, {snapshot, bindings, budget})).rejects.toMatchObject({code: "budgetExceeded"});
  expect(await run("return Number(7)", {budget})).toMatchObject({ok: true, returnValue: 7});
});

it("keeps saved synchronous frames separate from guest values", async () => {
  const source = `let leaked=null;function work(){mark();return leaked}return work();`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const bindings = {mark: declareHostOperation(() => entered(), "re-issue")};
  const original = run(source, {bindings});
  await ready;
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: null});
  const {restore} = await import("./restore.js");
  for (const location of ["bindings", "scope"]) {
    const changed = structuredClone(snapshot);
    const [id] = Object.entries(changed.heap).find(([,node]: [string, any]) => node.syncFrame !== undefined)!;
    const reference = {kind: "ref", id: Number(id)};
    if (location === "bindings") changed.bindings.leaked = reference;
    else {
      const scope = Object.values(changed.heap).find((node: any) => node.kind === "scope-frame" &&
        node.bindings.some(([name]: [string]) => name === "leaked")) as any;
      const binding = scope.bindings.find(([name]: [string]) => name === "leaked");
      scope.cells[binding[1]].value = reference;
    }
    expect(() => restore(changed, {source}), location).toThrow(/Internal .*frames cannot be guest data/);
  }
});

it("stores only synchronous continuation state in a saved ordinary frame", async () => {
  const source = `function work(){mark();return 7}return work();`;
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const bindings = {mark: declareHostOperation(() => entered(), "re-issue")};
  const original = run(source, {bindings});
  await ready;
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: 7});
  const [id,frame] = Object.entries(snapshot.heap).find(([,node]: [string, any]) => node.syncFrame !== undefined)!;
  expect(frame).not.toHaveProperty("objectState");
  const {restore} = await import("./restore.js");
  for (const patch of [{sent: [{type: "throw", value: "unused"}]}, {resultPrototype: null}, {state: "start"}, {objectState: {entries: []}}]) {
    const changed = structuredClone(snapshot);
    Object.assign(changed.heap[id], patch);
    expect(() => restore(changed, {source})).toThrow(/synchronous (function frame|call continuation)/);
  }
});
