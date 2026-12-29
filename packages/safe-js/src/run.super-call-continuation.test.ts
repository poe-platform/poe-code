import {expect, it, vi} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";
import {serializeSafeJSSnapshot} from "./dump.js";
import type {RunSnapshot} from "./run.js";

it.each([
  {name: "arrow super caller", source: "class B{constructor(){mark();this.n=7}}class C extends B{constructor(){const f=()=>super();f()}}return new C().n;", expected: 7},
  {name: "parent default parameters", source: "let count=0;class B{constructor(n=(count++,7)){mark();this.n=n}}class C extends B{constructor(){super()}}return [new C().n,count];", expected: [7,1]},
  {name: "parent Promise result", source: "const p=Promise.resolve(7);class B{constructor(){mark();return p}}class C extends B{constructor(){super()}}return new C()===p;", expected: true},
  {name: "second super call", source: "let calls=0;class B{constructor(){if(++calls===2)mark();this.n=7}}class C extends B{constructor(){super();super()}}try{new C()}catch(e){return [e.name,calls]}", expected: ["ReferenceError",2]},
  {name: "parent fields once", source: "let fields=0;class B{n=(fields++,4);constructor(){mark();this.n+=3}}class C extends B{m=(fields++,1);constructor(){super()}}return [new C().n,fields];", expected: [7,2]},
  {name: "completed parent loop", source: "class B{constructor(){let n=0;for(let i=0;i<1000;i++)n+=i;mark();this.n=n}}class C extends B{constructor(){super();this.n+=7}}return new C().n;", expected: 499507},
  {name: "ordinary parent receiver", source: "function B(){this.n=4;mark();return 1}class C extends B{constructor(){super();this.n+=3}}return new C().n;", expected: 7},
  {name: "private derived fields", source: "class B{#b=4;constructor(){mark();this.n=this.#b}}class C extends B{#c=3;constructor(){super();this.n+=this.#c}}return new C().n;", expected: 7},
  {name: "parent object result", source: "const object={n:4};class B{constructor(){mark();return object}}class C extends B{constructor(){super();this.n+=3}}return [new C()===object,object.n];", expected: [true,7]},
  {name: "parent prototype change", source: "class Other{constructor(){this.n=9}}class B{constructor(){Object.setPrototypeOf(C,Other);mark();this.n=7}}class C extends B{constructor(){super()}}return new C().n;", expected: 7},
  {name: "new.target", source: "class B{constructor(){mark();this.ok=new.target===C}}class C extends B{constructor(){super()}}return new C().ok;", expected: true},
  {name: "nested super frames", source: "class A{constructor(){mark();this.n=1}}class B extends A{constructor(){super();this.n+=2}}class C extends B{constructor(){super();this.n+=4}}return new C().n;", expected: 7},
  {name: "parent throws", source: "class B{constructor(){mark();throw new TypeError('bad')}}class C extends B{constructor(){try{super()}catch(e){return {name:e.name}}}}return new C().name;", expected: "TypeError"},
  {name: "derived parent primitive", source: "class B extends null{constructor(){mark();return 1}}class C extends B{constructor(){super()}}try{new C()}catch(e){return e.name}", expected: "TypeError"},
  {name: "argument effects", source: "const log=[];class B{constructor(n){mark();this.n=n}}class C extends B{constructor(){super(log.push('arg'))}}return [new C().n,log];", expected: [1,["arg"]]},
])("resumes a super constructor with $name", async ({source, expected}) => {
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
      (state: any) => state.kind === "call" && state.frame !== undefined))).toBe(true);
  } finally {original.resume();}
  expect(await original).toMatchObject({ok: true, returnValue: expected});
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, budget: new Budget({maxSteps: 500}), bindings: {
      mark: declareHostOperation(() => {throw new Error("Completed constructor repeated");}, "re-issue")
    }})).toMatchObject({ok: true, returnValue: expected});
  }
});

it("keeps the same receiver across super and derived bodies across successive checkpoints", async () => {
  const source = "class B{constructor(){this.n=1;mark(1);this.n+=2}}class C extends B{constructor(){super();mark(2);this.n+=4}}return new C().n;";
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
  {name: "derived body", source: "let count=0;class B{constructor(n){let total=0;for(let i=0;i<3;i++)total+=i;this.n=n}}class C extends B{#n=3;constructor(){let n=1;n++;super(n);count++;this.n+=this.#n}}return [new C().n,count];", expected: [5,1]},
  {name: "super arguments", source: "const log=[];function arg(){log.push('arg');return 7}class B{constructor(a,b){log.push('parent');this.n=b}}class C extends B{constructor(){super(log.push('first'),arg());log.push('last')}}return [new C().n,log];", expected: [7,["first","arg","parent","last"]]},
  {name: "super selection before argument mutation", source: "class B{constructor(){this.n=1}}class Other{constructor(){this.n=2}}class C extends B{constructor(){super(Object.setPrototypeOf(C,Other))}}return new C().n;", expected: 1},
  {name: "invalid super selection before argument mutation", source: "class B{}class C extends B{constructor(){super(Object.setPrototypeOf(C,B))}}Object.setPrototypeOf(C,null);try{new C()}catch(e){return e.name}", expected: "TypeError"},
  {name: "nested constructors", source: "let count=0;class I{constructor(){count++;this.n=7}}class C{constructor(){count++;this.inner=new I();this.n=3}}const c=new C();return [c.n,c.inner.n,count];", expected: [3,7,2]},
])("restores every scheduled super checkpoint in $name", async ({source, expected}) => {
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
