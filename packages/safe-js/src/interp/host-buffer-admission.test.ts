import {expect, it, vi} from "vitest";
import {setImmediate} from "node:timers/promises";
import {Budget} from "./budget.js";
import {hostErrorData} from "../error/shape.js";
import {createSubsetErrorValue} from "./exceptions.js";
import {copyHostValueToSandbox, wrapCallerInjectedBindings} from "./host-bridge.js";
import {cloneSharedArrayBufferStorage, createSharedArrayBufferStorage} from "./shared-array-buffer.js";
import {createSandboxClosure, measureSandboxData} from "./values.js";

function hostFunction() { return 0; }

function copiedBufferFixture() {
  const source = new ArrayBuffer(100);
  return {
    reference: new WeakRef(source),
    copied: wrapCallerInjectedBindings({source, hostFunction}, {budget: new Budget()})
  };
}

it.skipIf(typeof global.gc !== "function")("does not keep raw source storage alive through copy accounting", async () => {
  const fixture = copiedBufferFixture();
  for (let pass = 0; pass < 8; pass++) {
    await setImmediate();
    global.gc!();
  }
  expect(fixture.reference.deref()).toBeUndefined();
  expect((fixture.copied.source as ArrayBuffer).byteLength).toBe(100);
  expect(fixture.copied.hostFunction).toBeDefined();
});

const inputs = [
  ["ArrayBuffer", new ArrayBuffer(16)],
  ["SharedArrayBuffer", createSharedArrayBufferStorage(16, undefined, new Budget())],
  ["DataView", new DataView(new ArrayBuffer(16))],
  ["Uint32Array", new Uint32Array(4)]
] as const;

it.each(inputs)("charges %s once while reconciliation is deferred", (_, value) => {
  const expected = measureSandboxData([value]);
  const budget = new Budget({dataSize: 10 + expected});
  budget.chargeDataUsage(10);
  const release = budget.deferReconciliation();
  try {
    const copied = wrapCallerInjectedBindings({first: value, alias: value}, {budget});
    expect(copied.first).toBe(copied.alias);
    expect(measureSandboxData(Object.values(copied))).toBe(expected);
    expect(budget.currentDataSize).toBe(10 + expected);
  } finally { release(); }
});

it.each(["buffer", "view"])("checks cumulative nested %s storage before allocating another sibling", kind => {
  const values = Array.from({length: 3}, () => kind === "buffer" ? new ArrayBuffer(100) : new Uint8Array(100));
  const construct = Reflect.construct;
  let copies = 0;
  const spy = vi.spyOn(Reflect, "construct").mockImplementation((target, args, newTarget) => {
    if (target === ArrayBuffer) copies++;
    return construct(target, args, newTarget ?? target);
  });
  try {
    const budget = new Budget({dataSize: 150});
    expect(() => wrapCallerInjectedBindings({values}, {budget}))
      .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
    expect(copies).toBe(1);
    expect(budget.currentDataSize).toBe(0);
  } finally { spy.mockRestore(); }
});

it.each(["dataSize", "arrayLength"] as const)("checks a small view's complete backing storage against %s before copying it", limit => {
  const value = new Uint8Array(new ArrayBuffer(1000), 0, 1);
  const construct = Reflect.construct;
  let copies = 0;
  const spy = vi.spyOn(Reflect, "construct").mockImplementation((target, args, newTarget) => {
    if (target === ArrayBuffer) copies++;
    return construct(target, args, newTarget ?? target);
  });
  try {
    expect(() => wrapCallerInjectedBindings({value}, {budget: new Budget({[limit]: 50})}))
      .toThrow(expect.objectContaining({code: "budgetExceeded", budget: limit}));
    expect(copies).toBe(0);
  } finally { spy.mockRestore(); }
});

it.each(inputs)("leaves unrelated charges intact after %s admission fails", (_, value) => {
  const budget = new Budget({dataSize: 100});
  budget.chargeDataUsage(10);
  const release = budget.deferReconciliation();
  try {
    expect(() => wrapCallerInjectedBindings({first: value, get later(): never {
      budget.chargeDataUsage(7);
      throw new Error("stop");
    }}, {budget})).toThrow("stop");
    expect(budget.currentDataSize).toBe(17);
  } finally { release(); }
});

it.each(inputs)("rejects oversized %s before reading the next binding", (_, value) => {
  const budget = new Budget({dataSize: 10});
  const release = budget.deferReconciliation();
  let reads = 0;
  try {
    expect(() => wrapCallerInjectedBindings({first: value, get later() { reads++; return 1; }}, {budget}))
      .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
    expect(reads).toBe(0);
    expect(budget.currentDataSize).toBe(0);
  } finally { release(); }
});

it("counts the backing buffer once across different views while reconciliation is deferred", () => {
  const buffer = new ArrayBuffer(16);
  const bindings = {buffer, view: new DataView(buffer), words: new Uint32Array(buffer)};
  const expected = measureSandboxData(Object.values(bindings));
  const budget = new Budget({dataSize: expected});
  const release = budget.deferReconciliation();
  try {
    const copied = wrapCallerInjectedBindings(bindings, {budget});
    expect((copied.view as DataView).buffer).toBe(copied.buffer);
    expect((copied.words as Uint32Array).buffer).toBe(copied.buffer);
    expect(budget.currentDataSize).toBe(expected);
  } finally { release(); }
});

it("counts shared bytes once across different wrappers during nested copying", () => {
  const buffer = createSharedArrayBufferStorage(100, undefined, new Budget());
  const alias = cloneSharedArrayBufferStorage(buffer);
  const bindings = {values: [new Uint8Array(buffer), new Uint8Array(alias)]};
  const expected = measureSandboxData(Object.values(bindings));
  const budget = new Budget({dataSize: expected});
  const copied = wrapCallerInjectedBindings(bindings, {budget});
  const [first, second] = copied.values as Uint8Array[];
  expect(first!.buffer).not.toBe(second!.buffer);
  first![0] = 7;
  expect(second![0]).toBe(7);
  expect(budget.currentDataSize).toBe(expected);
});

it("includes shared storage growth observed between copied bindings", () => {
  const buffer = createSharedArrayBufferStorage(16, 100, new Budget());
  const alias = cloneSharedArrayBufferStorage(buffer);
  const budget = new Budget({dataSize: 50});
  let later = false;
  expect(() => wrapCallerInjectedBindings({first: buffer, get second() {
    buffer.grow(60);
    return new Uint8Array(alias);
  }, get later() {later = true; return 0;}}, {budget}))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
  expect(later).toBe(false);
  expect(budget.currentDataSize).toBe(0);
});

it.each([
  ["RegExp", false], ["RegExp", true],
  ["host Error", false], ["host Error", true],
  ["guest Error", false], ["guest Error", true]
] as const)("does not count storage already charged by a completed %s conversion twice (earlier alias=%s)", (kind, earlierAlias) => {
  const buffer = new ArrayBuffer(100);
  const container = kind === "RegExp" ? Object.assign(/abc/g, {extra: buffer})
    : kind === "guest Error" ? Object.assign(createSubsetErrorValue("Error", "boom", [], new Budget()), {extra: buffer})
    : new Error("boom");
  if (kind === "host Error") hostErrorData.set(container, {extra: buffer});
  const budget = new Budget({dataSize: 250});
  const values = earlierAlias ? [buffer, container, new ArrayBuffer(50)] : [container, new ArrayBuffer(50)];
  const copied = copyHostValueToSandbox(values, [], {budget}, {seen: new WeakMap()}, "<root>");
  expect(measureSandboxData([copied])).toBeLessThanOrEqual(250);
});

it("keeps unrelated leaf charges in the storage admission total", () => {
  expect(() => copyHostValueToSandbox([new Date(0), new ArrayBuffer(100)], [],
    {budget: new Budget({dataSize: 105})}, {seen: new WeakMap()}, "<root>"))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
});

it("keeps a copied buffer pending when a completed subtree charges its uncopied source", () => {
  const source = new ArrayBuffer(100);
  const closure = createSandboxClosure({call: () => undefined, retainedValues: () => [source]});
  const regex = Object.assign(/abc/g, {extra: closure});
  expect(() => copyHostValueToSandbox([source, regex, new ArrayBuffer(50)], [],
    {budget: new Budget({dataSize: 280})}, {seen: new WeakMap()}, "<root>"))
    .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
});
