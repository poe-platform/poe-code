import {expect, it, vi} from "vitest";
import {createRealm} from "../realm.js";
import {Budget} from "./budget.js";
import {createSubsetErrorValue} from "./exceptions.js";
import {copyHostValueToSandbox, wrapCallerInjectedBindings, type HostBridgeOptions} from "./host-bridge.js";
import {setSandboxPrototype} from "./object-model.js";
import {createSandboxClosure, createSandboxPromise, getPromiseProperties, isSandboxPromise, createSandboxDataMeasurement, measureSandboxData, reconcileCompiledValues} from "./values.js";

import {createWeakCollection, setWeakEntry} from "./weak-collection.js";
import {scopeDataRoots} from "./scope-data-roots.js";
import {Scope} from "./scope.js";
import {intrinsicDataRoots} from "./intrinsic-data-roots.js";
import {HostCallJournal} from "./host-call.js";

const key = "k".repeat(100);

it.each([
  ["shared guest captures", () => { const payload = {text: "x".repeat(50), symbol: Symbol(key)}; return [createSandboxClosure({call: () => undefined, retainedValues: () => [payload]}), createSandboxClosure({call: () => undefined, retainedValues: () => [payload]})]; }],
  ["aliased guest Promise", () => { const p = createSandboxPromise(new Promise(() => {})); getPromiseProperties(p).payload = "x".repeat(50); return [p, p]; }],
  ["shared Error prototype", () => { const prototype = {payload: "p".repeat(50)}; return [0, 1].map(() => { const e = createSubsetErrorValue("Error", "x", [], new Budget()); setSandboxPrototype(e, prototype); return e; }); }],
  ["symbol before guest capture", () => { const symbol = Symbol(key); return [symbol, createSandboxClosure({call: () => undefined, retainedValues: () => [symbol]})]; }],
  ["symbol after guest capture", () => { const symbol = Symbol(key); return [createSandboxClosure({call: () => undefined, retainedValues: () => [symbol]}), symbol]; }],
  ["guest Promise", () => { const promise = createSandboxPromise(new Promise(() => {})); getPromiseProperties(promise).payload = "x".repeat(50); return promise; }],
  ["guest closure", () => createSandboxClosure({call: () => undefined, properties: {payload: "x".repeat(50)}})],
  ["guest Error prototype", () => { const error = createSubsetErrorValue("Error", "x", [], new Budget()); setSandboxPrototype(error, {payload: "p".repeat(50)}); return error; }]
] as const)("includes an earlier nested %s in later RegExp scratch checks", (_, create) => {
  const bindings = {values: [create(), /abc/g]};
  const copied = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  const size = measureSandboxData(Object.values(copied));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  const budget = new Budget({dataSize: size + 12});
  expect(() => wrapCallerInjectedBindings(bindings, {budget})).not.toThrow();
  expect(budget.currentDataSize).toBe(size);
});

it("shares symbols already measured in an earlier sandbox binding", () => {
  const bindings = {a: createSandboxPromise(new Promise(() => {})), b: [Symbol.toStringTag, /abc/g]};
  const copied = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  const budget = new Budget({dataSize: measureSandboxData(Object.values(copied)) + 12});
  expect(() => wrapCallerInjectedBindings(bindings, {budget})).not.toThrow();
});

it.each([false, true])("counts a capture shared with an earlier binding (same closure=%s)", alias => {
  const payload = {text: "x".repeat(50), symbol: Symbol(key)};
  const first = createSandboxClosure({call: () => undefined, retainedValues: () => [payload]});
  const second = alias ? first : createSandboxClosure({call: () => undefined, retainedValues: () => [payload]});
  const bindings = {first, second: [second, /abc/g]};
  const copied = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  const size = measureSandboxData(Object.values(copied));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 12})})).not.toThrow();
});

it("remeasures a capture changed by a getter before compiling its returned RegExp", () => {
  const bindings = () => {
    const payload = {text: ""};
    return {
      first: createSandboxClosure({call: () => undefined, retainedValues: () => [payload]}),
      get later() {payload.text = "x".repeat(50); return /abc/g;}
    };
  };
  const copied = wrapCallerInjectedBindings(bindings(), {budget: new Budget()});
  const size = measureSandboxData(Object.values(copied));
  expect(() => wrapCallerInjectedBindings(bindings(), {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => wrapCallerInjectedBindings(bindings(), {budget: new Budget({dataSize: size + 12})})).not.toThrow();
});


it.each(["object", "symbol"] as const)("drains weak entries unlocked by a later borrowed %s before compiling", kind => {
  const target = kind === "object" ? {} : Symbol("weak");
  const weak = createWeakCollection("map");
  setWeakEntry(weak, target, "x".repeat(100));
  const first = createSandboxClosure({call: () => undefined, retainedValues: () => [weak]});
  const second = createSandboxClosure({call: () => undefined, retainedValues: () => [target]});
  for (const values of [[first, second, /abc/g], [second, first, /abc/g]]) {
    const bindings = {values};
    const size = measureSandboxData(Object.values(wrapCallerInjectedBindings(bindings, {budget: new Budget()})));
    expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 11})}))
      .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
    expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 12})})).not.toThrow();
  }
});

it("drains transitive weak entries before nested compilation", () => {
  const target = {};
  const next = {};
  const first = createWeakCollection("map");
  const second = createWeakCollection("map");
  setWeakEntry(first, target, next);
  setWeakEntry(second, next, "x".repeat(100));
  const closure = createSandboxClosure({call: () => undefined, retainedValues: () => [first, second, target]});
  const bindings = {values: [closure, /abc/g]};
  const size = measureSandboxData(Object.values(wrapCallerInjectedBindings(bindings, {budget: new Budget()})));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 12})})).not.toThrow();
});

it.each([false, true])("releases failed borrowed-copy storage (held=%s)", held => {
  const payload = {text: "x".repeat(100)};
  const closure = createSandboxClosure({call: () => undefined, retainedValues: () => [payload]});
  const bindings = {values: [closure, /abc/g]};
  const size = measureSandboxData(Object.values(wrapCallerInjectedBindings(bindings, {budget: new Budget()})));
  const budget = new Budget({dataSize: size + 21});
  budget.chargeDataUsage(10);
  const release = held ? budget.deferReconciliation() : undefined;
  try {
    expect(() => wrapCallerInjectedBindings(bindings, {budget}))
      .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
    if (!held) expect(budget.currentDataSize).toBe(10);
  } finally { release?.(); }
  if (held) reconcileCompiledValues(budget, ["x".repeat(10)]);
  expect(budget.currentDataSize).toBe(10);
});

it.each([false, true])("does not charge earlier compiled storage twice while measuring borrowed captures (held=%s)", held => {
  const payload = {text: "x".repeat(100)};
  const closure = createSandboxClosure({call: () => undefined, retainedValues: () => [payload]});
  const bindings = {first: [closure, /abc/g], second: [closure, /abc/g]};
  const budget = new Budget();
  const release = held ? budget.deferReconciliation() : undefined;
  try {
    const copied = wrapCallerInjectedBindings(bindings, {budget});
    expect(budget.currentDataSize).toBe(measureSandboxData(Object.values(copied)));
  } finally { release?.(); }
});

it("keeps partially copied containers visible around a borrowed capture", () => {
  const closure = createSandboxClosure({call: () => undefined, properties: {payload: "x".repeat(50)}});
  const bindings = {value: {text: "x".repeat(50), closure, nested: [new ArrayBuffer(40), /abc/g]}};
  const size = measureSandboxData(Object.values(wrapCallerInjectedBindings(bindings, {budget: new Budget()})));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 12})})).not.toThrow();
});

it.each([false, true])("stages host results with borrowed captures while excluding recovered owned closures (owned=%s)", owned => {
  const closure = createSandboxClosure({call: () => undefined, properties: {payload: "x".repeat(100)}});
  const native = () => undefined;
  const hostCalls = new HostCallJournal("source");
  hostCalls.nativeClosures.set(native, closure);
  const values = [owned ? native : closure, /abc/g];
  const baseline = owned ? measureSandboxData([closure]) : 0;
  const copy = (budget: Budget) => copyHostValueToSandbox(values, [], {budget, hostCalls}, {seen: new WeakMap()}, "<root>");
  const measured = new Budget(); measured.chargeDataUsage(baseline); copy(measured);
  for (const extra of [11, 12]) {
    const budget = new Budget({dataSize: measured.currentDataSize + extra}); budget.chargeDataUsage(baseline);
    if (extra === 11) expect(() => copy(budget)).toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
    else expect(() => copy(budget)).not.toThrow();
  }
});

it("visits overlapping borrowed graphs once during interleaved copy staging", () => {
  let visits = 0;
  const payload = createSandboxClosure({call: () => undefined, retainedValues: () => { visits++; return ["x".repeat(100)]; }});
  const values = Array.from({length: 200}, () => [createSandboxClosure({call: () => undefined, retainedValues: () => [payload]}), /abc/g]).flat();
  const budget = new Budget();
  const copied = wrapCallerInjectedBindings({values}, {budget});
  expect(visits).toBe(2); // One staging walk and a fresh final admission.
  expect(budget.currentDataSize).toBe(measureSandboxData(Object.values(copied)));
});


it("accounts a deferred function materialized between compilation checks", () => {
  const fixture = () => {
    const scope = new Scope();
    scope.declareDeferredFunction("f", "let", () => createSandboxClosure({call: () => undefined,
      properties: {payload: "x".repeat(1000)}}), () => {});
    const first = createSandboxClosure({call: () => undefined, retainedValues: () => scope.retainedDataRoots()});
    const second = createSandboxClosure({call: () => undefined, retainedValues: () => {scope.lookup("f"); return [];}});
    return {values: [first, /abc/g, second, /abc/g]};
  };
  const size = measureSandboxData(Object.values(wrapCallerInjectedBindings(fixture(), {budget: new Budget()})));
  expect(() => wrapCallerInjectedBindings(fixture(), {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => wrapCallerInjectedBindings(fixture(), {budget: new Budget({dataSize: size + 12})})).not.toThrow();
});

it("replaces a projected primitive charge when a later borrowed root exposes its carrier", () => {
  const target = {text: "x".repeat(100)};
  const projection = {};
  intrinsicDataRoots.set(projection, {target, values: [target.text]});
  const first = createSandboxClosure({call: () => undefined, retainedValues: () => [projection]});
  const second = createSandboxClosure({call: () => undefined, retainedValues: () => [target]});
  const bindings = {values: [first, /abc/g, second, /abc/g]};
  const size = measureSandboxData(Object.values(wrapCallerInjectedBindings(bindings, {budget: new Budget()})));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 11})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => wrapCallerInjectedBindings(bindings, {budget: new Budget({dataSize: size + 12})})).not.toThrow();
});


it("does not repeat projected primitive conversions at each compilation check", () => {
  const projection = {};
  intrinsicDataRoots.set(projection, {target: {}, values: [1n]});
  const closure = createSandboxClosure({call: () => undefined, retainedValues: () => [projection]});
  const stringify = vi.spyOn(BigInt.prototype, "toString");
  try {
    wrapCallerInjectedBindings({values: [closure, /a/g, /b/g, /c/g]}, {budget: new Budget()});
    expect(stringify).toHaveBeenCalledTimes(2); // Staging and final admission.
  } finally { stringify.mockRestore(); }
});


it.each(["replacement", "prepare-existing", "prepare-new", "prepare-created"] as const)("stages the native Promise actually returned by %s recovery", kind => {
  const fixture = () => {
    const native = new Promise(() => {});
    const existing = createSandboxPromise(new Promise(() => {}));
    const replacement = createSandboxPromise(new Promise(() => {}));
    getPromiseProperties(replacement).payload = "x".repeat(100);
    const options = kind === "replacement"
      ? {nativePromises: new WeakMap([[native, existing]]), promiseReplacements: new WeakMap([[existing, replacement]])}
      : {nativePromises: new WeakMap(kind === "prepare-existing" ? [[native, existing]] : []),
        realm: {prepareInputPromise: (create: () => unknown) => {if (kind === "prepare-created") create(); return replacement;}} as HostBridgeOptions["realm"]};
    return {bindings: {values: [native, /abc/g]}, options};
  };
  const copy = (budget: Budget) => {const {bindings, options} = fixture(); return wrapCallerInjectedBindings(bindings, {...options, budget});};
  const size = measureSandboxData(Object.values(copy(new Budget())));
  expect(() => copy(new Budget({dataSize: size + 11})))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => copy(new Budget({dataSize: size + 12}))).not.toThrow();
});

it("drops a projection when a later deferred drain exposes its real carrier", () => {
  const target = {text: "x".repeat(100)};
  const carrier = {};
  intrinsicDataRoots.set(carrier, {target, values: ["y".repeat(50)]});
  const root = {};
  let reads = 0;
  scopeDataRoots.set(root, {deferred: {chargeIdentity: root, collect() {}, read: () => ++reads >= 4 ? target : undefined}});
  const measurement = createSandboxDataMeasurement();
  try {
    measurement.add(root);
    measurement.add(carrier);
    expect(measurement.size()).toBe(107);
    expect(measurement.size()).toBe(107);
  } finally { measurement.dispose(); }
});


it("stages prepared Promise metadata alongside copied native properties", () => {
  const fixture = () => {
    const native = Object.assign(new Promise(() => {}), {own: "n".repeat(50), nested: /abc/g});
    const prepared = createSandboxPromise(new Promise(() => {}));
    getPromiseProperties(prepared).payload = "x".repeat(100);
    return {bindings: {values: [native, /abc/g]}, realm: {
      prepareInputPromise: (create: () => unknown) => {create(); return prepared;}
    } as HostBridgeOptions["realm"]};
  };
  const copy = (budget: Budget) => {const {bindings, realm} = fixture(); return wrapCallerInjectedBindings(bindings, {budget, realm});};
  const size = measureSandboxData(Object.values(copy(new Budget())));
  expect(() => copy(new Budget({dataSize: size + 11})))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => copy(new Budget({dataSize: size + 12}))).not.toThrow();
});


it.each([false, true])("reconciles overwritten prepared Promise properties and aliases (held=%s)", held => {
  const native = Object.assign(new Promise(() => {}), {payload: {regex: /abc/g}});
  const prepared = createSandboxPromise(new Promise(() => {}));
  getPromiseProperties(prepared).payload = "x".repeat(100);
  const budget = new Budget();
  const release = held ? budget.deferReconciliation() : undefined;
  try {
    const copied = wrapCallerInjectedBindings({first: [native, native], second: /abc/g}, {
      budget, realm: {prepareInputPromise: (create: () => unknown) => {create(); return prepared;}} as HostBridgeOptions["realm"]
    });
    const [first, second] = copied.first as unknown[];
    expect(first).toBe(second);
    expect(isSandboxPromise(first)).toBe(true);
    expect(typeof getPromiseProperties(first as typeof prepared).payload).toBe("object");
    expect(budget.currentDataSize).toBe(measureSandboxData(Object.values(copied)));
  } finally {release?.();}
});


it("counts an imported Promise exposed separately from its prepared wrapper", () => {
  const fixture = () => {
    let imported: ReturnType<typeof createSandboxPromise> | undefined;
    const prepared = createSandboxPromise(new Promise(() => {}));
    return {bindings: {
      first: new Promise(() => {}),
      get later() {return [imported, /abc/g];}
    }, realm: {prepareInputPromise: (create: () => typeof prepared) => {imported = create(); return prepared;}} as HostBridgeOptions["realm"]};
  };
  const copy = (budget: Budget) => {const {bindings, realm} = fixture(); return wrapCallerInjectedBindings(bindings, {budget, realm});};
  const size = measureSandboxData(Object.values(copy(new Budget())));
  expect(() => copy(new Budget({dataSize: size + 11})))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => copy(new Budget({dataSize: size + 12}))).not.toThrow();
});


it("does not charge a copied sibling again through prepared Promise metadata", () => {
  const fixture = () => {
    const shared = {payload: "x".repeat(100)};
    const native = Object.assign(new Promise(() => {}), {shared});
    const prepared = createSandboxPromise(new Promise(() => {}));
    return {bindings: {values: [shared, native, /abc/g]}, realm: {
      prepareInputPromise: (create: () => unknown) => {create(); return prepared;}
    } as HostBridgeOptions["realm"]};
  };
  const copy = (budget: Budget) => {const {bindings, realm} = fixture(); return wrapCallerInjectedBindings(bindings, {budget, realm});};
  const size = measureSandboxData(Object.values(copy(new Budget())));
  expect(() => copy(new Budget({dataSize: size + 11})))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(() => copy(new Budget({dataSize: size + 12}))).not.toThrow();
});


it("keeps the same realm input peak when a Promise property aliases its parent", async () => {
  const evaluate = async (cycle: boolean, budget: Budget) => {
    const parent: Record<string, unknown> = {big: "P".repeat(2000)};
    parent.promise = Object.assign(new Promise(() => {}), {back: cycle ? parent : null});
    const realm = createRealm({bindings: {value: parent}, budget});
    try {expect(await realm.evaluate("return 1")).toMatchObject({ok: true, returnValue: 1});}
    finally {await realm.close();}
  };
  const baseline = new Budget();
  await evaluate(false, baseline);
  const budget = new Budget({dataSize: baseline.peakDataSize});
  await evaluate(true, budget);
  expect(budget.peakDataSize).toBeLessThanOrEqual(baseline.peakDataSize);
});
