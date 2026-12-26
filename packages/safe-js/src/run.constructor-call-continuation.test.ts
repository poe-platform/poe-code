import {expect, it} from "vitest";
import {Budget, declareHostOperation, dump, run} from "./index.js";

it.each([
  {name: "returned closure", source: "function C(){this.n=7;mark();return ()=>[this.n,new.target===C]}const read=new C();return read();", expected: [7,true]},
  {name: "dynamic mapped arguments", source: "const C=Function('mark','n','arguments[1]++;mark();this.n=n');return new C(mark,6).n;", expected: 7},
  {name: "completed loop", source: "function C(){let total=0;for(let i=0;i<1000;i++)total+=i;mark();this.total=total}return new C().total;", expected: 499500},
  {name: "implicit receiver return", source: "function C(){this.value=4;mark();this.value+=3}const value=new C();return [value.value,value instanceof C,Object.getPrototypeOf(value)===C.prototype];", expected: [7,true,true]},
  {name: "primitive return", source: "function C(){this.value=4;mark();return 123}return new C().value;", expected: 4},
  {name: "null return", source: "function C(){this.value=4;mark();return null}return new C().value;", expected: 4},
  {name: "explicit object return", source: "const object={n:7};function C(){this.n=4;mark();return object}return new C()===object;", expected: true},
  {name: "Promise return", source: "const promise=Promise.resolve(7);function C(){mark();return promise}return new C()===promise;", expected: true},
  {name: "new.target", source: "function C(){mark();this.target=new.target}return new C().target===C;", expected: true},
  {name: "nested constructors", source: "function Inner(){mark();this.value=7}function Outer(){this.inner=new Inner();this.n=3}const object=new Outer();return [object.n,object.inner.value];", expected: [3,7]},
  {name: "callee and argument order", source: "const events=[];const object={get C(){events.push('get');return function C(n){events.push('body');mark();this.value=n}}};const value=new object.C(events.push('arg'));return [events,value.value];", expected: [["get","arg","body"],2]},
  {name: "abrupt completion", source: "const log=[];function C(){try{mark();throw new TypeError('bad')}finally{log.push('finally')}}try{new C()}catch(e){return [e.name,log]}", expected: ["TypeError",["finally"]]},
  {name: "captured prototype", source: "function C(){mark();C.prototype={};this.n=1}const prototype=C.prototype;const value=new C();return Object.getPrototypeOf(value)===prototype;", expected: true},
  {name: "parameter initialization", source: "let calls=0;function C(n=(calls++,7)){mark();this.n=n}const object=new C();return [object.n,calls];", expected: [7,1]},
])("resumes an ordinary constructor with $name", async ({source, expected}) => {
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

it("keeps the same constructor receiver across successive checkpoints", async () => {
  const source = "function C(){this.n=1;mark(1);this.n+=2;mark(2);this.n+=4}return new C().n;";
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
