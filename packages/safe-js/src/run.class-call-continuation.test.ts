import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";
import {serializeSafeJSSnapshot} from "./dump.js";
import type {RunSnapshot} from "./run.js";

it.each([
  {name: "dynamic class", source: "const C=Function('return class C{constructor(mark){mark();this.n=7}}')();return new C(mark).n;", expected: 7},
  {name: "parameter scope", source: "let count=0;class C{constructor(n=(count++,7)){mark();this.n=n}}return [new C().n,count];", expected: [7,1]},
  {name: "unassimilated Promise", source: "const p=Promise.resolve(7);class C{constructor(){mark();return p}}return new C()===p;", expected: true},
  {name: "derived null return", source: "class C extends null{constructor(){mark();return null}}try{new C()}catch(e){return e.name}", expected: "TypeError"},
  {name: "derived repeated super", source: "class B{}class C extends B{constructor(){super();mark();super()}}try{new C()}catch(e){return e.name}", expected: "ReferenceError"},
  {name: "completed loop", source: "class C{constructor(){let total=0;for(let i=0;i<1000;i++)total+=i;mark();this.total=total}}return new C().total;", expected: 499500},
  {name: "base receiver and fields", source: "class C{#n=4;constructor(){mark();this.#n+=3}read(){return this.#n}}const c=new C();return [c.read(),c instanceof C,Object.getPrototypeOf(c)===C.prototype];", expected: [7,true,true]},
  {name: "base primitive return", source: "class C{constructor(){this.n=7;mark();return 4}}return new C().n;", expected: 7},
  {name: "base null return", source: "class C{constructor(){this.n=7;mark();return null}}return new C().n;", expected: 7},
  {name: "explicit closure return", source: "class C{constructor(){this.n=7;mark();return ()=>[this.n,new.target===C]}}return (new C())();", expected: [7,true]},
  {name: "derived before super", source: "class B{constructor(n){this.n=n}}class C extends B{#n=3;constructor(){mark();super(4)}read(){return this.n+this.#n}}return new C().read();", expected: 7},
  {name: "derived after super", source: "class B{constructor(){this.n=4}}class C extends B{constructor(){super();mark();this.n+=3}}return new C().n;", expected: 7},
  {name: "derived object without super", source: "const value={n:7};class C extends null{constructor(){mark();return value}}return new C()===value;", expected: true},
  {name: "derived invalid primitive", source: "class C extends null{constructor(){mark();return 1}}try{new C()}catch(e){return e.name}", expected: "TypeError"},
  {name: "derived uninitialized receiver", source: "class C extends null{constructor(){mark();return}}try{new C()}catch(e){return e.name}", expected: "ReferenceError"},
  {name: "super argument progress", source: "const events=[];function arg(){mark();return 7}class B{constructor(a,b){this.n=b}}class C extends B{constructor(){super(events.push('first'),arg())}}return [new C().n,events];", expected: [7,["first"]]},
  {name: "changed super constructor", source: "class B{constructor(){this.n=1}}class Other{constructor(){this.n=7}}function arg(){Object.setPrototypeOf(C,Other);mark();return 0}class C extends B{constructor(){super(arg())}}return new C().n;", expected: 1},
  {name: "removed super constructor", source: "class B{constructor(){this.n=1}}function arg(){Object.setPrototypeOf(C,null);mark();return 0}class C extends B{constructor(){super(arg())}}return new C().n;", expected: 1},
  {name: "initially invalid super constructor", source: "class B{}function arg(){Object.setPrototypeOf(C,B);mark();return 0}class C extends B{constructor(){super(arg())}}Object.setPrototypeOf(C,null);try{new C()}catch(e){return e.name}", expected: "TypeError"},
  {name: "nested class constructors", source: "class Inner{constructor(){mark();this.n=7}}class Outer{constructor(){this.inner=new Inner()}}return new Outer().inner.n;", expected: 7},
  {name: "abrupt completion", source: "const log=[];class C{constructor(){try{mark();throw new TypeError('bad')}finally{log.push('finally')}}}try{new C()}catch(e){return [e.name,log]}", expected: ["TypeError",["finally"]]},
])("resumes a class constructor with $name", async ({source, expected}) => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered(), "re-issue")}});
  await Promise.race([ready, original.then(() => {throw new Error("Run completed before mark");})]);
  await original.pause();
  let snapshot;
  try {
    snapshot = JSON.parse(await dump(original));
    expect(snapshot.execution).toBeDefined();
    expect(Object.values(snapshot.heap ?? {}).some((node: any) => Object.values(node.expressionStates ?? {}).some(
      (state: any) => state.kind === "new" && state.frame !== undefined))).toBe(true);
  } finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: expected});
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, budget: new Budget({maxSteps: 500}), bindings: {
      mark: declareHostOperation(() => {throw new Error("Completed constructor repeated");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("keeps the same class receiver across successive checkpoints", async () => {
  const source = "class C{constructor(){this.n=1;mark(1);this.n+=2;mark(2);this.n+=4}}return new C().n;";
  let entered!: () => void;
  let ready = new Promise<void>(resolve => {entered = resolve;});
  const original = run(source, {bindings: {mark: declareHostOperation((n: number) => {if(n===1)entered();}, "re-issue")}});
  await ready;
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
    mark: declareHostOperation(() => {throw new Error("Completed constructor repeated");}, "re-issue")
  }})).toMatchObject({ok: true, returnValue: 7});
});

it.each([
  {name: "derived body", source: "let count=0;class B{constructor(n){this.n=n}}class C extends B{#n=3;constructor(){let n=1;n++;super(n);count++;this.n+=this.#n}}return [new C().n,count];", expected: [5,1]},
  {name: "super arguments", source: "const log=[];function arg(){log.push('arg');return 7}class B{constructor(a,b){this.n=b}}class C extends B{constructor(){super(log.push('first'),arg());log.push('last')}}return [new C().n,log];", expected: [7,["first","arg","last"]]},
  {name: "nested constructors", source: "let count=0;class I{constructor(){count++;this.n=7}}class C{constructor(){count++;this.inner=new I();this.n=3}}const c=new C();return [c.n,c.inner.n,count];", expected: [3,7,2]},
])("restores every scheduled class checkpoint in $name", async ({source, expected}) => {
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

it.each(["missing", "other class", "other instance"])("rejects a class frame with %s construction state", async change => {
  const source = "class Other{constructor(){this.read=()=>this}}const other=new Other();class C{constructor(stop){this.read=()=>this;if(stop)mark();this.n=7}}const previous=new C(false);return new C(true).n;";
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
  const frame = Object.values(snapshot.heap).find((value: any) => value.syncFrame !== undefined) as any;
  const own = frame.environment.construction;
  if (change === "missing") delete frame.environment.construction;
  else {
    const current = snapshot.heap[own.id];
    const [id] = Object.entries(snapshot.heap).find(([id,value]: [string, any]) => value.kind === "construction-environment" &&
      Number(id) !== own.id && (change === "other class" ? value.constructor.id !== current.constructor.id : value.constructor.id === current.constructor.id))!;
    frame.environment.construction = {kind: "ref", id: Number(id)};
  }
  const {restore} = await import("./restore.js");
  expect(() => restore(snapshot, {source})).toThrow(/class construction|class frame/i);
});
