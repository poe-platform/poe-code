import {expect, it} from "vitest";
import {Budget} from "./budget.js";
import {restoreDataView} from "./data-view.js";
import {createSharedArrayBufferStorage, receiveSharedArrayBufferStorage} from "./shared-array-buffer.js";
import {restoreTypedArrayView} from "./typed-array.js";

it.each(["create", "receive"])("does not retain a shared-buffer preflight charge during %s", operation => {
  const budget = new Budget({dataSize: 100});
  budget.chargeDataUsage(10);
  const release = budget.deferReconciliation();
  try {
    const buffer = operation === "create"
      ? createSharedArrayBufferStorage(16, undefined, budget)
      : receiveSharedArrayBufferStorage(new SharedArrayBuffer(16), budget);
    expect(buffer.byteLength).toBe(16);
    expect(budget.currentDataSize).toBe(10);
  } finally { release(); }
});

it.each(["DataView", "Uint8Array"])("releases temporary backing growth after restoring an out-of-bounds %s", kind => {
  const buffer = new ArrayBuffer(2, {maxByteLength: 16});
  const budget = new Budget({dataSize: 100});
  budget.chargeDataUsage(10);
  const release = budget.deferReconciliation();
  try {
    if (kind === "DataView") restoreDataView(buffer, 4, 4, budget);
    else restoreTypedArrayView(buffer, 4, 4, budget, Uint8Array);
    expect(buffer.byteLength).toBe(2);
    expect(budget.currentDataSize).toBe(10);
  } finally { release(); }
});

it.each(["DataView", "Uint8Array"])("checks %s temporary growth before changing backing storage", kind => {
  const buffer = new ArrayBuffer(2, {maxByteLength: 16});
  new Uint8Array(buffer).set([3, 7]);
  const budget = new Budget({dataSize: 15});
  budget.chargeDataUsage(10);
  const release = budget.deferReconciliation();
  try {
    expect(() => kind === "DataView"
      ? restoreDataView(buffer, 4, 4, budget)
      : restoreTypedArrayView(buffer, 4, 4, budget, Uint8Array))
      .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
    expect(Array.from(new Uint8Array(buffer))).toEqual([3, 7]);
    expect(budget.currentDataSize).toBe(10);
  } finally { release(); }
});

it.each(["create", "receive"])("rejects oversized shared storage during %s without retaining charges", operation => {
  const budget = new Budget({dataSize: 25});
  budget.chargeDataUsage(10);
  const release = budget.deferReconciliation();
  try {
    expect(() => operation === "create"
      ? createSharedArrayBufferStorage(16, undefined, budget)
      : receiveSharedArrayBufferStorage(new SharedArrayBuffer(16), budget))
      .toThrow(expect.objectContaining({code: "budgetExceeded", budget: "dataSize"}));
    expect(budget.currentDataSize).toBe(10);
  } finally { release(); }
});
