import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";
import {serializeSafeJSSnapshot} from "./dump.js";
import type {RunSnapshot} from "./run.js";

it.each([
  {"name": "sloppy block function", "source": "return (0,eval)('var x=typeof f;mark();{function f(){return 7}}[x,typeof f,f()]');", "expected": ["undefined", "function", 7]},
  {"name": "direct sloppy block function", "source": "const fn=Function(\"mark\",\"eval('var x=typeof f;mark();{function f(){return 7}}var y=typeof f===\\\"function\\\"?f():f');return [x,y]\");return fn(mark);", "expected": ["undefined", 7]},
  {"name": "deleted Annex B binding", "source": "return (0,eval)('{function f(){return 1}}delete f;mark();let had=Object.hasOwn(globalThis,\"f\");{function f(){return 7}}[had,f()]');", "expected": [false, 7]},
  {name: "optional indirect eval", source: "globalThis.n=7;let n=3;return eval?.('mark();n');", expected: 7},
  {name: "aliased indirect eval", source: "globalThis.n=7;const evaluate=eval;return evaluate('mark();n');", expected: 7},
  {name: "own strict directive", source: "return (0,eval)('\"use strict\";let n=7;mark();n');", expected: 7},
  {name: "parenthesized non-directive", source: "return (0,eval)('(\"use strict\");var n=7;mark();delete n');", expected: true},
  {name: "sloppy var declaration", source: "const f=Function('mark',\"eval('var n=4;mark();n+=3');return n\");return f(mark);", expected: 7},
  {name: "strict eval declaration", source: "let n=1;const value=eval('var n=7;mark();n');return [value,n];", expected: [7,1]},
  {name: "finally completion", source: "let n=0;const value=eval('try{123}finally{mark();n++}');return [value,n];", expected: [123,1]},
  {name: "disposal", source: "let n=0;const value=eval('{using x={[Symbol.dispose](){n++}};mark();7}');return [value,n];", expected: [7,1]},
  {name: "abrupt eval", source: "try{eval('mark();throw new TypeError(\"bad\")')}catch(e){return e.name}", expected: "TypeError"},
  {name: "captured new.target", source: "function C(){eval('mark();this.n=new.target===C')}return new C().n;", expected: true},
  {name: "private class scope", source: "class C{#n=7;read(){return eval('mark();this.#n')}}return new C().read();", expected: 7},
  {name: "completed eval loop", source: "return eval('let n=0;for(let i=0;i<1000;i++)n+=i;mark();n+7');", expected: 499507},
  {name: "direct lexical scope", source: "let n=4;const value=eval('n++;mark();n+=2');return [n,value];", expected: [7,7]},
  {name: "indirect global scope", source: "globalThis.n=7;let n=3;return (0,eval)('mark();n');", expected: 7},
  {name: "statement completion", source: "return eval('123;let x=(mark(),1);let y');", expected: 123},
  {name: "captured eval binding", source: "const read=eval('let n=7;mark();()=>n');return read();", expected: 7},
  {name: "nested eval", source: "return eval('eval(\"mark();7\")');", expected: 7},
  {name: "callee argument effects", source: "let n=0;const value=eval((n++,'mark();7'));return [value,n];", expected: [7,1]},
  {name: "super caller", source: "class B{constructor(){mark();this.n=7}}class C extends B{constructor(){eval('super()')}}return new C().n;", expected: 7},
  {name: "ordinary child call", source: "function work(){mark();return 7}return eval('work()');", expected: 7},
])("resumes eval with $name", async ({source, expected}) => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(snapshot.execution).toBeDefined();
  expect(Object.values(snapshot.heap ?? {}).some((node: any) => node.syncFrame !== undefined && node.executionRoot?.script)).toBe(true);
  expect(await original).toMatchObject({ok: true, returnValue: expected});
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, budget: new Budget({maxSteps: 500}), bindings: {
      mark: declareHostOperation(() => {throw new Error("Completed eval repeated");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("keeps the same eval lexical scope across successive checkpoints", async () => {
  const source = "return eval('let n=1;mark(1);n+=2;mark(2);n+=4');";
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation((n: number) => {if(n===1)entered();}, "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let first;
  try {first = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: 7});
  ready = new Promise<void>(resolve => {entered = resolve;});
  const resumed = run(source, {snapshot: first, bindings: {mark: declareHostOperation((n: number) => {
    expect(n).toBe(2);entered();
  }, "re-issue")}});
  await ready;
  await resumed.pause();
  let second;
  try {second = JSON.parse(await dump(resumed));}
  finally {resumed.resume();}
  expect(await resumed).toMatchObject({ok: true, returnValue: 7});
  expect(await run(source, {snapshot: second, budget: new Budget({maxSteps: 100}), bindings: {
    mark: declareHostOperation(() => {throw new Error("Completed eval repeated");}, "re-issue")
  }})).toMatchObject({ok: true, returnValue: 7});
});

it.each([
  {name: "loop and completion", source: "return eval('let n=0;for(let i=0;i<3;i++)n+=i;n');", expected: 3},
  {name: "nested calls", source: "let n=0;function f(){return ++n}return eval('f()+f()');", expected: 3},
  {name: "finally value", source: "let n=0;return eval('try{123}finally{n++;n++}');", expected: 123},
])("restores every scheduled eval checkpoint in $name", async ({source, expected}) => {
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
    expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("instantiates eval declarations inside a linked source module", async () => {
  expect(await run('export const n=eval("f();function f(){return 7}");', {sourceType: "module"}))
    .toMatchObject({ok: true, returnValue: {n: 7}});
});

it.each(["source", "scope", "strictness"])("rejects an eval frame with mismatched %s", async change => {
  const source = "let n=7;return eval('mark();n');";
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: 7});
  const frame = Object.values(snapshot.heap).find((node: any) => node.syncFrame !== undefined && node.executionRoot?.script) as any;
  const call = Object.values(snapshot.heap).flatMap((node: any) => Object.values(node.expressionStates ?? {}))
    .find((call: any) => call.frame !== undefined && snapshot.heap[call.frame.id] === frame) as any;
  if (change === "source") snapshot.heap[call.args.id].items[0] = "mark();8";
  else if (change === "scope") frame.closureScope = frame.scope;
  else frame.executionRoot.strict = false;
  const {restore} = await import("./restore.js");
  expect(() => restore(snapshot, {source})).toThrow(/eval.*frame|eval.*source|eval.*scope/i);
});

it.each(["eval", "(0,eval)", "eval?."])("resumes foreign %s in its defining realm", async invocation => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const owner = await run('globalThis.n=7;return eval', {bindings: {
    mark: declareHostOperation(() => entered(), "re-issue")
  }});
  const source = `globalThis.n=3;let local=11;return [${invocation}('mark();[n++,typeof local]'),${invocation}('n'),n];`;
  const original = run(source, {bindings: {eval: owner.returnValue}});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(Object.values(snapshot.heap).some((node: any) => node.syncFrame !== undefined && node.executionRoot?.script)).toBe(true);
  expect(await original).toMatchObject({ok: true, returnValue: [[7, "undefined"], 8, 3]});
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {eval: owner.returnValue,
      mark: declareHostOperation(() => {throw new Error("Completed foreign eval repeated");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: [[7, "undefined"], 8, 3]});
  }
});

it("keeps each realm's builtins distinct while reconnecting the run's clock and console", async () => {
  const messages: unknown[][] = [];
  const sink = {log: (...args: unknown[]) => {messages.push(args);}, error: () => {}};
  const clock = {now: () => 42, snapshot: () => ({next: 42}), restore: () => {}};
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const owner = await run('return eval', {sink, clock, bindings: {
    mark: declareHostOperation(() => entered(), "re-issue")
  }});
  const evaluate = owner.returnValue;
  const source = `const value=foreignEval('mark();console.log("owner");Date.now()');
    console.log("caller");return [value,Date.now(),foreignEval("console.log")===console.log,foreignEval("Date.now")===Date.now];`;
  const original = run(source, {sink, clock, bindings: {foreignEval: evaluate}});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {snapshot = JSON.parse(await dump(original));}
  finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: [42, 42, false, false]});
  expect(messages).toEqual([["owner"], ["caller"]]);
  messages.length = 0;
  expect(await run(source, {snapshot, sink, clock, bindings: {foreignEval: evaluate,
    mark: declareHostOperation(() => {throw new Error("Completed foreign eval repeated");}, "re-issue")
  }})).toMatchObject({ok: true, returnValue: [42, 42, false, false]});
  expect(messages).toEqual([["owner"], ["caller"]]);
});

it("uses the active run's checkpoint schedule inside foreign eval", async () => {
  const owner = await run('return eval');
  const source = `return foreignEval('let n=0;for(let i=0;i<3;i++)n+=i;n');`;
  let time = 0;
  const now = vi.spyOn(Date, "now").mockImplementation(() => ++time);
  const snapshots: RunSnapshot[] = [];
  try {
    expect(await run(source, {bindings: {foreignEval: owner.returnValue}, snapshotIntervalMs: 1, snapshotBackend: {
      async read() {return undefined;},
      async write(snapshot) {snapshots.push(JSON.parse(serializeSafeJSSnapshot(snapshot)));},
      async remove() {}
    }})).toMatchObject({ok: true, returnValue: 3});
  } finally {now.mockRestore();}
  const frames = snapshots.filter(snapshot => Object.values(snapshot.heap ?? {}).some((value: any) => value.syncFrame && value.executionRoot?.script));
  expect(frames.length).toBeGreaterThan(1);
  for (const snapshot of frames) {
    expect(await run(source, {snapshot, bindings: {foreignEval: owner.returnValue}}))
      .toMatchObject({ok: true, returnValue: 3});
  }
});

it("reconnects a foreign realm host binding used again after recovery", async () => {
  const entered = Promise.withResolvers<void>();
  const owner = await run("return eval", {bindings: {
    mark: declareHostOperation((value: number) => {if (value === 1) entered.resolve();}, "re-issue")
  }});
  const source = 'return foreignEval("mark(1);mark(2);7");';
  const original = run(source, {bindings: {foreignEval: owner.returnValue}});
  await Promise.race([entered.promise, original.then(() => {throw new Error("Run completed before mark");})]);
  let snapshot;
  try {await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: 7});}
  for (let cycle = 0; cycle < 2; cycle++) {
    const mark = vi.fn();
    expect(await run(source, {snapshot, bindings: {
      foreignEval: owner.returnValue, mark: declareHostOperation(mark, "re-issue"),
      get unused() {throw new Error("Unrelated input was read");}
    }})).toMatchObject({ok: true, returnValue: 7});
    expect(mark.mock.calls).toEqual([[2]]);
  }
});
