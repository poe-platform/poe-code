import {expect, it, vi} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";
import {serializeSafeJSSnapshot} from "./snapshot/dump-format.js";
import type {RunSnapshot} from "./run.js";

it.each([
  {name: "ordinary", declaration: "function work(value){mark();return this.base+value}", target: "work", receiver: "({base:3})", expected: 7},
  {name: "async", declaration: "async function work(value){mark();return this.base+value}", target: "work", receiver: "({base:3})", expected: 7},
  {name: "generator", declaration: "function* work(){mark();yield 7}const g=work()", target: "g.next", receiver: "g", expected: {value: 7, done: false}},
  {name: "async generator", declaration: "async function* work(){mark();yield 7}const g=work()", target: "g.next", receiver: "g", expected: {value: 7, done: false}},
].flatMap(entry => [
  {method: "call", invoke: `${entry.target}.call(${entry.receiver},4)`},
  {method: "apply", invoke: `${entry.target}.apply(${entry.receiver},{get length(){prepare();return 1},get 0(){prepare();return 4}})`},
  {method: "Reflect.apply", invoke: `Reflect.apply(${entry.target},${entry.receiver},{get length(){prepare();return 1},get 0(){prepare();return 4}})`},
  {method: "bind", invoke: `${entry.target}.bind(${entry.receiver},4)()`},
  {method: "nested forwarding", invoke: `Function.prototype.call.call(${entry.target}.bind(${entry.receiver}),null,4)`}
].map(invocation => ({...entry, ...invocation}))))("resumes $name through $method without repeating arguments or body", async ({declaration, invoke, expected}) => {
  const source = `${declaration};return await ${invoke}`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {
    mark: declareHostOperation(() => reached(), "re-issue"),
    prepare: declareHostOperation(() => {}, "re-issue")
  }});
  await Promise.race([ready, original.then(() => {throw new Error("Call completed before checkpoint");})]);
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: expected});
  }
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {
      mark: declareHostOperation(() => {throw new Error("Completed call repeated");}, "re-issue"),
      prepare: declareHostOperation(() => {throw new Error("Completed argument preparation repeated");}, "re-issue")
    }}))
      .toMatchObject({ok: true, returnValue: expected});
  }
});

it.each([
  {name: "ordinary parameters", source: "function work(value=mark(),...rest){return [value,rest,this.base]}return work.bind({base:3})(undefined,4)", expected: [7, [4], 3]},
  {name: "async parameters", source: "async function work(value=mark(),...rest){return [value,rest,this.base]}return await work.apply({base:3},[undefined,4])", expected: [7, [4], 3]},
  {name: "generator parameters", source: "function* work(value=mark()){yield value}const g=work.call(null);return g.next()", expected: {value: 7, done: false}},
  {name: "async generator parameters", source: "async function* work(value=mark()){yield value}const g=Reflect.apply(work,null,[]);return await g.next()", expected: {value: 7, done: false}},
  {name: "return through finally", source: "function* work(){try{yield 1}finally{mark();yield 3}}const g=work();g.next();return [g.return.call(g,7),g.next()]", expected: [{value: 3, done: false}, {value: 7, done: true}]},
  {name: "async throw through catch", source: "async function* work(){try{yield 1}catch(e){mark();yield e}}const g=work();await g.next();return await Reflect.apply(g.throw,g,[7])", expected: {value: 7, done: false}},
  {name: "callee identity", source: "let target=function(){mark();return 7};const bound=target.bind(null);target=()=>0;return bound()", expected: 7},
  {name: "async promise order", source: "const events=[];Promise.resolve().then(()=>events.push('tick'));async function work(){events.push('body');mark();await 0;events.push('tail')}await work.call(null);events.push('done');return events", expected: ["body", "tick", "tail", "done"]},
  {name: "async generator promise order", source: "const events=[];Promise.resolve().then(()=>events.push('tick'));async function* work(){events.push('body');mark();await 0;events.push('tail');yield 7}const g=work();await Reflect.apply(g.next,g,[]);events.push('done');return events", expected: ["body", "tick", "tail", "done"]},
  {name: "ordinary throw and finally", source: "const events=[];function work(){try{mark();throw 7}finally{events.push('finally')}}try{work.apply(null,[])}catch(error){return [error,events]}", expected: [7, ["finally"]]},
])("restores indirect $name", async ({source, expected}) => {
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => {reached();return 7;}, "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Call completed before checkpoint");})]);
  let snapshot;
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: expected});
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Completed call repeated");}, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: expected});
});

it("preserves the target realm through foreign bound calls", async () => {
  const owner = await run("function work(mark){mark();return {n:7}}work.expected=Object.prototype;return work");
  expect(owner.ok).toBe(true);
  const source = "const value=foreign.bind(null,mark)();return [value.n,Object.getPrototypeOf(value)===foreign.expected]";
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
    expect(await original).toMatchObject({ok: true, returnValue: [7, true]});
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Completed foreign call repeated");}, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: [7, true]});
});

it("restores each scheduled checkpoint around indirect argument preparation", async () => {
  const source = "const events=[];function work(value){events.push('body');return value}const args={get length(){events.push('length');return 1},get 0(){events.push('arg');return 7}};const value=Reflect.apply(work,null,args);return [value,events]";
  const expected = [7, ["length", "arg", "body"]];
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
  expect(snapshots.length).toBeGreaterThan(0);
  for (const snapshot of snapshots) expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: expected});
});

it.each([
  "{valueOf(){mark();return 1}}",
  "{valueOf(){return this},toString(){mark();return '1'}}",
  "{[Symbol.toPrimitive](){mark();return 1}}",
  "new Proxy({valueOf(){return 1}},{get(target,key){mark(String(key));return target[key]}})"
].flatMap(length => ["work.apply(null,args)", "Reflect.apply(work,null,args)", "Function.prototype.apply.call(work,null,args)"]
  .map(invoke => ({length, invoke}))))("keeps argument-length coercion separate from target forwarding: $invoke $length", async ({length, invoke}) => {
  const source = `function work(value){return value+10}const args={length:${length},0:7};return ${invoke}`;
  let reached!: () => void;
  const ready = new Promise<void>(resolve => {reached = resolve;});
  const observed: (string | undefined)[] = [];
  const original = run(source, {bindings: {mark: declareHostOperation((key?: string) => {observed.push(key);reached();}, "re-issue")}});
  await ready;
  let snapshot: RunSnapshot;
  let completed: (string | undefined)[];
  try {
    await original.pause();
    snapshot = JSON.parse(await dump(original));
    completed = [...observed];
  } finally {
    original.resume();
    expect(await original).toMatchObject({ok: true, returnValue: 17});
  }
  expect(await run(source, {snapshot, bindings: {mark: (key?: string) => {if (completed.includes(key)) throw new Error("Repeated length coercion");}}}))
    .toMatchObject({ok: true, returnValue: 17});
});

it("preserves length coercion and the target at every published checkpoint", async () => {
  const source = "const events=[];function work(value){events.push('body');return value}const args={length:{valueOf(){events.push('valueOf');return 1}},get 0(){events.push('arg');return 7}};const value=Reflect.apply(work,null,args);return [value,events]";
  const expected = [7, ["valueOf", "arg", "body"]];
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
  expect(snapshots.length).toBeGreaterThan(0);
  for (const snapshot of snapshots) expect(await run(source, {snapshot})).toMatchObject({ok: true, returnValue: expected});
});

it.each([
  {declaration: "function work(){mark(2);return 7}const bound=work.bind(null)", expected: 7},
  {declaration: "async function work(){mark(2);return 7}const bound=work.bind(null)", expected: 7},
  {declaration: "function* work(){mark(2);yield 7}const g=work();const bound=g.next.bind(g)", expected: {value: 7, done: false}},
  {declaration: "async function* work(){mark(2);yield 7}const g=work();const bound=g.next.bind(g)", expected: {value: 7, done: false}},
])("captures a bound target after restoring the bound function itself: $declaration", async ({declaration, expected}) => {
  const source = `${declaration};mark(1);return await bound()`;
  let snapshot;
  for (const stage of [1, 2]) {
    let reached!: () => void;
    const ready = new Promise<void>(resolve => {reached = resolve;});
    const active = run(source, {snapshot, bindings: {mark: declareHostOperation((value: number) => {
      if (value < stage) throw new Error("Completed effect repeated");
      if (value === stage) reached();
    }, "re-issue")}});
    await Promise.race([ready, active.then(() => {throw new Error("Call completed before checkpoint");})]);
    try {
      await active.pause();
      snapshot = JSON.parse(await dump(active));
    } finally {
      active.resume();
      expect(await active).toMatchObject({ok: true, returnValue: expected});
    }
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Completed effect repeated");}, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: expected});
});
