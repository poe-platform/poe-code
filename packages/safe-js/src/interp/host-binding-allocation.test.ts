import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {HostCallJournal} from "./host-call.js";
import {importedPromiseSnapshots} from "./promise-state.js";
import {copyHostValueToSandbox, wrapCallerInjectedBindings, type HostBridgeOptions} from "./host-bridge.js";
import {createSandboxClosure, isSandboxClosure, isSandboxPromise, measureSandboxData, reconcileCompiledValues} from "./values.js";

it.each([
  ["Date", new Date(0)],
  ["RegExp", /abc/g],
  ["boxed string", Object("abc")],
  ["boxed number", Object(7)],
  ["RegExp with a Date property", Object.assign(/abc/g, {extra: new Date(0)})]
] as const)("charges an aliased %s binding once", (_, value) => {
  const budget = new Budget();
  const copied = wrapCallerInjectedBindings({a: value, b: value}, {budget});
  expect(copied.a).toBe(copied.b);
  const size = measureSandboxData(Object.values(copied));
  expect(budget.currentDataSize).toBe(size);
  if (value instanceof Date) {
    expect(() => wrapCallerInjectedBindings({a: value, b: value}, {budget: new Budget({dataSize: size})}))
      .not.toThrow();
  }
});

it("releases converted Date data when a later binding rejects admission", () => {
  const budget = new Budget({dataSize: 100});
  budget.chargeDataUsage(10);
  expect(() => wrapCallerInjectedBindings({first: new Date(0), get later(): never {throw new Error("stop");}}, {budget}))
    .toThrow("stop");
  expect(budget.currentDataSize).toBe(10);
});

it("counts held RegExp compilation storage once in the admitted graph", () => {
  const budget = new Budget();
  const release = budget.deferReconciliation();
  try {
    const copied = wrapCallerInjectedBindings({value: /abc/g}, {budget});
    expect(budget.currentDataSize).toBe(measureSandboxData(Object.values(copied)));
  } finally { release(); }
});

it("admits a RegExp when the budget covers its compilation scratch peak", () => {
  // This pattern needs 55 units while compiling and retains 43 afterwards.
  const budget = new Budget({dataSize: 55});
  const copied = wrapCallerInjectedBindings({value: /abc/g}, {budget});
  expect(budget.currentDataSize).toBe(measureSandboxData(Object.values(copied)));
});

it.each([new Date(0), /abc/g])("charges a host %s result once", async value => {
  const budget = new Budget();
  const copied = wrapCallerInjectedBindings({read: () => value}, {budget});
  if (!isSandboxClosure(copied.read)) throw new Error("Missing host function");
  const before = budget.currentDataSize;
  const result = await copied.read.call([], {stack: []});
  expect(budget.currentDataSize - before).toBe(measureSandboxData([result]));
});


it("includes an admitted string binding in later compiler scratch checks", () => {
  expect(() => wrapCallerInjectedBindings({text: "x".repeat(100), regex: /abc/g},
    {budget: new Budget({dataSize: 154})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
});

it.each([false, true])("cleans up its own storage while retaining an unrelated getter allocation (held=%s)", held => {
  const budget = new Budget();
  budget.chargeDataUsage(10);
  const release = held ? budget.deferReconciliation() : undefined;
  try {
    expect(() => wrapCallerInjectedBindings({date: new Date(0), get later(): never {
      budget.chargeDataUsage(7);
      throw new Error("stop");
    }}, {budget})).toThrow("stop");
    expect(budget.currentDataSize).toBe(17);
  } finally { release?.(); }
});

it("does not charge a cached host conversion again", () => {
  const budget = new Budget();
  const state = {seen: new WeakMap()};
  const method = () => 1;
  const first = copyHostValueToSandbox(method, [], {budget}, state, "<method>");
  const before = budget.currentDataSize;
  expect(copyHostValueToSandbox(method, [], {budget}, state, "<method>")).toBe(first);
  expect(budget.currentDataSize).toBe(before);
});

it.each([158, 159])("includes earlier copied buffer storage in compiler scratch checks (%s)", dataSize => {
  const budget = new Budget({dataSize});
  const copy = () => wrapCallerInjectedBindings({values: [new ArrayBuffer(100), /abc/g]}, {budget});
  if (dataSize === 158) expect(copy).toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  else expect(() => copy()).not.toThrow();
});

it.each(["callback", "proof", "realm"] as const)("does not charge a recovered %s closure and its captures as copied data", kind => {
  const budget = new Budget();
  const guest = createSandboxClosure({call: () => undefined, retainedValues: () => ["x".repeat(100)]});
  budget.chargeDataUsage(measureSandboxData([guest]));
  const before = budget.currentDataSize;
  const native = () => undefined;
  const hostCalls = new HostCallJournal("source");
  hostCalls.nativeClosures.set(native, guest);
  const copied = copyHostValueToSandbox({fn: native, text: "new"}, [],
    {budget, ...(kind === "proof" ? {proofFunctions: new WeakMap([[native, guest]])}
      : kind === "realm" ? {realm: {hostCalls} as HostBridgeOptions["realm"]} : {hostCalls})},
    {seen: new WeakMap()}, "<root>") as {fn: unknown};
  expect(copied.fn).toBe(guest);
  expect(budget.currentDataSize - before).toBe(measureSandboxData([{fn: undefined, text: "new"}]));
});

it("counts a symbol shared by distinct boxed bindings once", () => {
  const symbol = Symbol("x".repeat(30));
  const bindings = {a: Object(symbol), b: Object(symbol)};
  const measured = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  const size = measureSandboxData(Object.values(measured));
  const budget = new Budget({dataSize: size});
  expect(() => wrapCallerInjectedBindings(bindings, {budget})).not.toThrow();
  expect(budget.currentDataSize).toBe(size);
});

it("shares symbol accounting between a property key and a boxed value", () => {
  const symbol = Symbol("x".repeat(30));
  const bindings = {first: {[symbol]: true}, later: Object(symbol)};
  const copied = wrapCallerInjectedBindings(bindings, {budget: new Budget()});
  const size = measureSandboxData(Object.values(copied));
  const budget = new Budget({dataSize: size});
  expect(() => wrapCallerInjectedBindings(bindings, {budget})).not.toThrow();
  expect(budget.currentDataSize).toBe(size);
});

it.each([false, true])("cleans up failed copy compilation according to the existing hold lifetime (held=%s)", held => {
  const budget = new Budget();
  budget.chargeDataUsage(10);
  const release = held ? budget.deferReconciliation() : undefined;
  try {
    expect(() => wrapCallerInjectedBindings({date: new Date(0), regex: /abc/g, get later(): never {
      throw new Error("stop");
    }}, {budget})).toThrow("stop");
    expect(budget.currentDataSize).toBe(held ? 65 : 10);
  } finally { release?.(); }
  reconcileCompiledValues(budget, ["x".repeat(10)]);
  expect(budget.currentDataSize).toBe(10);
});

it.each([
  ["without an active compiler owner", false, false, undefined],
  ["under a hold", true, true, undefined],
  ["at the two-copy scratch peak", true, false, 126]
] as const)("accounts imported RegExp settlement and its checkpoint copy %s", async (_, active, held, dataSize) => {
  const budget = new Budget({dataSize});
  const operation = active ? budget.acquireCompileOwner() : undefined;
  const release = held ? budget.deferReconciliation() : undefined;
  try {
    const copied = wrapCallerInjectedBindings({input: Promise.resolve(/abc/g)}, {budget, compileOwner: operation?.owner});
    if (!isSandboxPromise(copied.input)) throw new Error("Missing imported promise");
    const baseline = budget.currentDataSize;
    const result = await copied.input.promise;
    const captured = importedPromiseSnapshots.get(copied.input);
    expect(captured).toMatchObject({ok: true});
    if (!captured?.ok) throw new Error("Missing checkpoint value");
    expect(captured.state.value).not.toBe(result);
    expect(budget.currentDataSize - baseline).toBe(measureSandboxData([result, captured.state.value]));
  } finally {release?.(); operation?.release();}
});

it("does not allocate a second copy of an already imported native promise", () => {
  const budget = new Budget();
  const value = new Promise(() => {});
  const promiseIdentities = new WeakMap();
  const first = copyHostValueToSandbox(value, [], {budget}, {seen: new WeakMap(), promiseIdentities}, "<root>");
  const before = budget.currentDataSize;
  const second = copyHostValueToSandbox({value}, [], {budget}, {seen: new WeakMap(), promiseIdentities}, "<root>");
  expect((second as {value: unknown}).value).toBe(first);
  expect(budget.currentDataSize - before).toBe(measureSandboxData([{value: undefined}]));
});

it.each(["string", "symbol"])("includes a nested %s in later compiler scratch checks", kind => {
  const value = kind === "string" ? "x".repeat(100) : Object(Symbol("x".repeat(100)));
  expect(() => wrapCallerInjectedBindings({values: [value, /abc/g]}, {budget: new Budget({dataSize: 154})}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
});

it("releases compiler scratch when a later input getter releases its hold", () => {
  const budget = new Budget();
  const release = budget.deferReconciliation();
  try {
    const copied = wrapCallerInjectedBindings({regex: /abc/g, get later() {release(); return 1;}}, {budget});
    expect(budget.currentDataSize).toBe(measureSandboxData(Object.values(copied)));
  } finally { release(); }
});
