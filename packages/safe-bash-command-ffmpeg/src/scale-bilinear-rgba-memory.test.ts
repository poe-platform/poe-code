import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { scaleBilinearRgba } from "./scale-bilinear-rgba.js";

const frame: MediaVideoFrame = {
  width: 16, height: 16, data: new Uint8Array(1024),
  ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true
};

it("admits bilinear output, intermediate pixels and coefficients before allocating", async t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 + 8 * 8 * 4 });
  budget.allocateMemory(16);
  const coefficients = t.mock.method(Array, "from");
  const intermediate = t.mock.method(globalThis, "Int16Array", new Proxy(Int16Array, {}));
  const output = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(scaleBilinearRgba(frame, 8, 8, budget), /maxMemoryBytes/);
  assert.equal(coefficients.mock.callCount(), 0);
  assert.equal(intermediate.mock.callCount(), 0);
  assert.equal(output.mock.callCount(), 0);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});

it("releases bilinear scratch storage while retaining output pixels and frame timing", async () => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(16);
  const result = await scaleBilinearRgba(frame, 8, 8, budget);
  assert.equal(budget.getStats().currentMemoryBytes, 16 + result.data.byteLength);
  assert.ok(budget.getStats().peakMemoryBytes > 16 + result.data.byteLength + 8 * 16 * 8);
  assert.equal(result.ptsSeconds, frame.ptsSeconds);
  assert.equal(result.durationSeconds, frame.durationSeconds);
  assert.equal(result.keyframe, frame.keyframe);
});

for (const allocation of ["coefficients", "intermediate", "output"] as const) {
  it(`releases bilinear reservations when ${allocation} allocation fails`, async t => {
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(16);
    if (allocation === "coefficients") t.mock.method(Array, "from", () => { throw new Error("allocation failed"); });
    else {
      const name = allocation === "intermediate" ? "Int16Array" : "Uint8Array";
      t.mock.method(globalThis, name, new Proxy(globalThis[name], {
        construct() { throw new Error("allocation failed"); }
      }));
    }
    await assert.rejects(scaleBilinearRgba(frame, 8, 8, budget), /allocation failed/);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}

for (const failure of ["cancel", "cpu"] as const) {
  it(`releases bilinear reservations after ${failure} during filtering`, async t => {
    const limits = { maxCpuMs: Infinity };
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(16);
    const controller = new AbortController();
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        queueMicrotask(() => {
          if (failure === "cancel") controller.abort(new Error("scale cancelled"));
          else limits.maxCpuMs = -1;
        });
        return Reflect.construct(target, args);
      }
    }));
    await assert.rejects(scaleBilinearRgba(frame, 32, 32, budget, controller.signal),
      failure === "cancel" ? /scale cancelled/ : /maxCpuMs/);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}

it("returns identity frames without a new reservation", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 });
  budget.allocateMemory(16);
  assert.equal(await scaleBilinearRgba(frame, 16, 16, budget), frame);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});
