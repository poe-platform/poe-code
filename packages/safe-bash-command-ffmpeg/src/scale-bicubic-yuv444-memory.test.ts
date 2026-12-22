import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { scalePlanarYuv } from "./scale-planar-yuv.js";

const data = new Uint8Array(8 * 8 * 4);
const frame: MediaVideoFrame = {
  width: 8, height: 8, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
  native: { width: 8, height: 8, rgba: data, pixels: new Uint8Array(192).fill(128),
    format: 5, colorspace: 5, fullRange: 0 }
};

for (const kind of ["YUV", "RGB"]) {
  const input = { ...frame };
  if (kind === "RGB") delete input.native;
  it(`admits bicubic ${kind} planes and weights before allocation`, async t => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 });
    budget.allocateMemory(16);
    const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
    const weights = t.mock.method(Array, "from");
    await assert.rejects(scalePlanarYuv(input, 12, 12, "yuv444p", "bicubic", budget), /maxMemoryBytes/);
    assert.equal(arrays.mock.callCount(), 0);
    assert.equal(weights.mock.callCount(), 0);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });

  it(`retains bicubic ${kind} planes and frame metadata while releasing scratch`, async () => {
    const budget = new MediaBudgetTracker();
    const output = (await scalePlanarYuv(input, 12, 12, "yuv444p", "bicubic", budget))!;
    assert.equal(budget.getStats().currentMemoryBytes, 12 * 12 * 7);
    assert.equal(output.native!.rgba, output.data);
    assert.equal(output.native!.pixels.length, 12 * 12 * 3);
    assert.equal(output.native!.format, 5);
    assert.equal(output.ptsSeconds, frame.ptsSeconds);
    assert.equal(output.durationSeconds, frame.durationSeconds);
    assert.equal(output.keyframe, frame.keyframe);
    assert.equal(output.native!.colorspace, frame.native!.colorspace);
    assert.equal(output.native!.fullRange, frame.native!.fullRange);
  });

  for (const failure of ["allocation", "cancel", "cpu"] as const) {
    it(`releases bicubic ${kind} reservations after ${failure}`, async t => {
      const limits = { maxCpuMs: Infinity };
      const budget = new MediaBudgetTracker(limits);
      budget.allocateMemory(16);
      const controller = new AbortController();
      t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
        construct(target, args) {
          if (failure === "allocation") throw new Error("allocation failed");
          if (failure === "cancel") queueMicrotask(() => controller.abort(new Error("scale cancelled")));
          if (failure === "cpu") limits.maxCpuMs = -1;
          return Reflect.construct(target, args);
        }
      }));
      await assert.rejects(scalePlanarYuv(input, 32, 32, "yuv444p", "bicubic", budget, controller.signal),
        failure === "allocation" ? /allocation failed/ : failure === "cancel" ? /scale cancelled/ : /maxCpuMs/);
      assert.equal(budget.getStats().currentMemoryBytes, 16);
    });
  }
}
