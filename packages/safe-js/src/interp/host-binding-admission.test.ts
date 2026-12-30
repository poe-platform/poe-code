import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {wrapCallerInjectedBindings} from "./host-bridge.js";
import {createSandboxClosure, createSandboxPromise, getPromiseProperties, measureSandboxData} from "./values.js";
import {intrinsicDataRoots} from "./intrinsic-data-roots.js";
import {createWeakCollection, setWeakEntry} from "./weak-collection.js";
import {scopeDataRoots} from "./scope-data-roots.js";
import {HostCallJournal} from "./host-call.js";

it.each([["x", {0: "x"}], [7, {}]])("preserves existing property enumeration for %s", (bindings, expected) => {
  expect(wrapCallerInjectedBindings(bindings as never, {budget: new Budget()})).toEqual(expected);
});

it("stops observing bindings when a value exceeds its admission budget", () => {
  const reads: string[] = [];
  const bindings = {
    get first() {reads.push("first"); return "too long";},
    get later() {reads.push("later"); return 1;}
  };
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({stringLength: 2})})).toThrow();
  expect(reads).toEqual(["first"]);
});

it.each(["string", "object", "array"])("checks cumulative dataSize before reading another binding after a %s", kind => {
  const reads: string[] = [];
  const value = kind === "string" ? "x".repeat(80) : kind === "object" ? {text: "x".repeat(80)} : ["x".repeat(80)];
  const bindings = {
    get first() {reads.push("first"); return "x".repeat(40);},
    get large() {reads.push("large"); return value;},
    get later(): never {reads.push("later"); throw new Error("later getter ran");}
  };
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: 100})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(reads).toEqual(["first", "large"]);
});

it("counts shared binding graphs once while admitting each root", () => {
  const shared = {text: "x".repeat(80)};
  const budget = new Budget({dataSize: 100});
  const copied = wrapCallerInjectedBindings({a: shared, b: shared, c: {shared}}, {budget});
  expect(copied.a).toBe(copied.b);
  expect(copied.c).toEqual({shared: copied.a});
  expect(budget.currentDataSize).toBeLessThanOrEqual(100);
});

it("replaces projected primitive charges when a later binding retains their owner", () => {
  const target = {text: "x".repeat(30)};
  const projection = {};
  intrinsicDataRoots.set(projection, {target, values: [target.text]});
  const first = createSandboxClosure({call: () => undefined, retainedValues: () => [projection]});
  const second = createSandboxClosure({call: () => undefined, retainedValues: () => [target]});
  const expected = measureSandboxData([first, second]);
  const budget = new Budget({dataSize: expected});
  const copied = wrapCallerInjectedBindings({first, second}, {budget});
  expect(budget.currentDataSize).toBe(measureSandboxData(Object.values(copied)));
});

it("charges newly reachable weak values before observing another binding", () => {
  const key = {};
  const weak = createWeakCollection("map");
  setWeakEntry(weak, key, "x".repeat(80));
  const first = createSandboxClosure({call: () => undefined, retainedValues: () => [weak]});
  const second = createSandboxClosure({call: () => undefined, retainedValues: () => [key]});
  let later = false;
  expect(() => wrapCallerInjectedBindings({first, second, get later() {later = true; return 1;}},
    {budget: new Budget({dataSize: 60})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(later).toBe(false);
});

it.each(["direct", "object"])("remeasures mutable captures after a later getter changes them (%s)", kind => {
  const payload = {text: "small"};
  const closure = createSandboxClosure({call: () => undefined, retainedValues: () => [payload]});
  const reads: string[] = [];
  const bindings = {
    first: kind === "direct" ? closure : {closure},
    get mutate() {reads.push("mutate"); payload.text = "x".repeat(500); return 1;},
    get later() {reads.push("later"); return 1;}
  };
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: 100})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(reads).toEqual(["mutate"]);
});

it.each(["journal", "proof", "promise"])("remeasures reused %s capabilities nested in binding data", kind => {
  const payload = {text: "small"};
  const closure = createSandboxClosure({call: () => undefined, retainedValues: () => [payload]});
  const native = () => undefined;
  const nativePromise = new Promise(() => {});
  const promise = createSandboxPromise(nativePromise, {trackReplay: false});
  getPromiseProperties(promise).payload = payload;
  const hostCalls = new HostCallJournal("binding-admission");
  hostCalls.nativeClosures.set(native, closure);
  const reads: string[] = [];
  const bindings = {
    first: {value: kind === "promise" ? nativePromise : native},
    get mutate() {reads.push("mutate"); payload.text = "x".repeat(500); return 1;},
    get later() {reads.push("later"); return 1;}
  };
  try {
    expect(() => wrapCallerInjectedBindings(bindings, {
      budget: new Budget({dataSize: 100}),
      ...(kind === "journal" ? {hostCalls} : kind === "proof" ? {proofFunctions: new WeakMap([[native, closure]])}
        : {nativePromises: new WeakMap([[nativePromise, promise]])})
    })).toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
    expect(reads).toEqual(["mutate"]);
  } finally {hostCalls.dispose();}
});

it.each(["getter", "conversion", "budget"])("does not retain failed input charges after a %s failure", failure => {
  const budget = new Budget({dataSize: 100});
  budget.chargeDataUsage(10);
  const bindings = {
    first: "x".repeat(60),
    get second() {
      if (failure === "getter") throw new Error("stop");
      return failure === "conversion" ? {get bad() {return 1;}} : "y".repeat(60);
    }
  };
  expect(() => wrapCallerInjectedBindings(bindings, {budget})).toThrow();
  expect(budget.currentDataSize).toBe(10);
  expect(wrapCallerInjectedBindings({ok: "z".repeat(60)}, {budget})).toEqual({ok: "z".repeat(60)});
  expect(budget.currentDataSize).toBe(70);
});

it.each([false, true])("checks captured data changed by a binding descriptor trap (enumerable=%s)", enumerable => {
  const payload = {text: "small"};
  const first = createSandboxClosure({call: () => undefined, retainedValues: () => [payload]});
  const reads: PropertyKey[] = [];
  const bindings = new Proxy({first, later: 1}, {
    getOwnPropertyDescriptor(target, key) {
      const descriptor = Reflect.getOwnPropertyDescriptor(target, key)!;
      if (key === "later") {payload.text = "x".repeat(500); descriptor.enumerable = enumerable;}
      return descriptor;
    },
    get(target, key, receiver) {reads.push(key); return Reflect.get(target, key, receiver);}
  });
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: 100})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(reads).toEqual(["first"]);
});

it("does not rescan deferred captures for unrelated scalar data bindings", () => {
  let reads = 0;
  const roots = Array.from({length: 10}, () => {
    const root = {};
    scopeDataRoots.set(root, {deferred: {chargeIdentity: root, read: () => {reads++; return undefined;}, collect: () => {}}});
    return root;
  });
  const value = createSandboxClosure({call: () => undefined, retainedValues: () => roots});
  measureSandboxData([value]);
  const baseline = reads;
  reads = 0;
  const bindings = {value, ...Object.fromEntries(Array.from({length: 50}, (_, i) => [`k${i}`, i]))};
  wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  expect(reads).toBe(baseline);
});

it("checks admission without accumulating provisional charges under a reconciliation hold", () => {
  const budget = new Budget({dataSize: 100});
  const release = budget.deferReconciliation();
  try {
    expect(wrapCallerInjectedBindings({a: "x".repeat(30), b: "y".repeat(30)}, {budget}))
      .toEqual({a: "x".repeat(30), b: "y".repeat(30)});
    expect(budget.currentDataSize).toBe(60);
  } finally {release();}
});

it("preserves the first conversion failure without reading later binding getters", () => {
  const reads: string[] = [];
  const bindings = {
    get first() {reads.push("first"); return {get value() {reads.push("nested"); return 1;}};},
    get later(): never {reads.push("later"); throw new Error("later getter failed");}
  };
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget()})).toThrow("accessor property");
  expect(reads).toEqual(["first"]);
});

it("interleaves binding descriptors and reads in caller key order", () => {
  const log: string[] = [];
  const target = {
    get first() {
      Object.defineProperty(target, "hidden", {enumerable: true});
      return 1;
    },
    hidden: 2,
    [Symbol("ignored")]: 3
  };
  Object.defineProperty(target, "hidden", {enumerable: false});
  const bindings = new Proxy(target, {
    ownKeys(value) {log.push("keys"); return Reflect.ownKeys(value);},
    getOwnPropertyDescriptor(value, key) {log.push(`descriptor:${String(key)}`); return Reflect.getOwnPropertyDescriptor(value, key);},
    get(value, key, receiver) {log.push(`get:${String(key)}`); return Reflect.get(value, key, receiver);}
  });
  expect(wrapCallerInjectedBindings(bindings, {budget: new Budget()})).toEqual({first: 1, hidden: 2});
  expect(log).toEqual(["keys", "descriptor:first", "get:first", "descriptor:hidden", "get:hidden"]);
});

it("keeps shared input identities and special binding names", () => {
  const shared = {value: 7};
  const fn = () => 9;
  const bindings = Object.assign(Object.create({inherited: 3}), {a: shared, b: shared, f: fn, g: fn});
  Object.defineProperty(bindings, "__proto__", {value: shared, enumerable: true});
  const copied = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  expect(Object.keys(copied)).toEqual(["a", "b", "f", "g", "__proto__"]);
  expect(copied.a).toBe(copied.b);
  expect(copied.f).toBe(copied.g);
  expect(Object.hasOwn(copied, "__proto__")).toBe(true);
  expect(copied.__proto__).toBe(copied.a);
  expect(Object.getPrototypeOf(copied)).toBe(Object.prototype);
});
