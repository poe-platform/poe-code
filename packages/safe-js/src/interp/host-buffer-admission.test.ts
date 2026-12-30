import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {wrapCallerInjectedBindings} from "./host-bridge.js";
import {createSharedArrayBufferStorage} from "./shared-array-buffer.js";
import {measureSandboxData} from "./values.js";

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
