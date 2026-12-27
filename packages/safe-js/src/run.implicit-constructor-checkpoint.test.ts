import {expect, it} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([
  {name: "forwarded arguments", source: "class B {constructor(a, b) {mark(); this.n = a + b}} class C extends B {} return new C(3, 4).n;"},
  {name: "several implicit constructors", source: "class B {constructor(a, b) {mark(); this.n = a + b}} class C extends B {} class D extends C {} return new D(3, 4).n;"},
  {name: "returned object", source: "class B {constructor() {mark(); return {n: 7}}} class C extends B {} return new C().n;"},
  {name: "thrown completion", source: "class B {constructor() {mark(); throw 7}} class C extends B {} try {new C()} catch (e) {return e}"},
  {name: "derived private fields", source: "class B {constructor() {mark(); this.n = 3}} class C extends B {#n = 4; get() {return this.n + this.#n}} return new C().get();"},
  {name: "argument forwarding without iteration", source: "Array.prototype[Symbol.iterator] = () => {throw 99}; class B {constructor(a, b) {mark(); this.n = a + b}} class C extends B {} return new C(3, 4).n;"},
  {name: "dynamic class", source: "const C = eval('class B {constructor() {mark(); this.n = 7}}; class C extends B {}; C'); return new C().n;"}
])("restores an implicit constructor: $name", async ({source}) => {
  const entered = Promise.withResolvers<void>();
  const original = run(source, {bindings: {mark: declareHostOperation(() => entered.resolve(), "re-issue")}});
  await Promise.race([entered.promise, original.then(() => {throw new Error("Finished before checkpoint");})]);
  let snapshot;
  try {await original.pause(); snapshot = JSON.parse(await dump(original));}
  finally {original.resume(); expect(await original).toMatchObject({ok: true, returnValue: 7});}
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Repeated constructor prefix");}, "re-issue")}}))
      .toMatchObject({ok: true, returnValue: 7});
  }
});

it("recaptures an implicit constructor across successive parent checkpoints", async () => {
  const source = `class Base {constructor(a, b) {mark(1); this.n = a; mark(2); this.n += b; this.target = new.target}}
    class Middle extends Base {} class Child extends Middle {#x = 1; get() {return this.n + this.#x}}
    const value = new Child(2, 4);
    return [value.get(), value.target === Child, Child.length, String(Child)];`;
  const expected = [7, true, 0, "class Child extends Middle {#x = 1; get() {return this.n + this.#x}}"];
  let snapshot;
  for (const point of [1, 2]) {
    const entered = Promise.withResolvers<void>();
    const execution = run(source, {snapshot, bindings: {mark: declareHostOperation((n: number) => {
      if (n < point) throw new Error("Repeated constructor work");
      if (n === point) entered.resolve();
    }, "re-issue")}});
    await Promise.race([entered.promise, execution.then(() => {throw new Error("Finished before checkpoint");})]);
    try {await execution.pause(); snapshot = JSON.parse(await dump(execution));}
    finally {execution.resume(); expect(await execution).toMatchObject({ok: true, returnValue: expected});}
  }
  expect(await run(source, {snapshot, bindings: {mark: declareHostOperation(() => {throw new Error("Repeated constructor work");}, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: expected});
});
