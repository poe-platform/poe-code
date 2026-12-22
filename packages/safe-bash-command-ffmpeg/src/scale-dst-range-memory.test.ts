import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { scalePlanarYuv } from "./scale-planar-yuv.js";

const data = new Uint8Array(16 * 16 * 4);
const frame: MediaVideoFrame = {
  width: 16, height: 16, data, ptsSeconds: 0, durationSeconds: 0.2, keyframe: true,
  native: { width: 16, height: 16, rgba: data, pixels: new Uint8Array(384).fill(128),
    format: 0, colorspace: 5, fullRange: 0 }
};

it("range conversion retains accounted native samples without changing its input", async () => {
  const budget = new MediaBudgetTracker();
  const output = (await scalePlanarYuv(frame, 12, 12, "yuv420p", "bicubic", budget, undefined, 1))!;
  assert.equal(output.native!.fullRange, 1);
  assert.equal(output.native!.rgba, output.data);
  assert.equal(budget.getStats().currentMemoryBytes, 12 * 12 * 5.5);
  assert.equal(frame.native!.fullRange, 0);
  assert.ok(frame.native!.pixels.every(sample => sample === 128));
});

for (const failure of ["memory", "cancel", "cpu"] as const) {
  it(`range conversion releases reservations after ${failure}`, async t => {
    const limits = { maxCpuMs: Infinity, maxMemoryBytes: failure === "memory" ? 16 : Infinity };
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(16);
    const controller = new AbortController();
    const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (failure === "cancel") queueMicrotask(() => controller.abort(new Error("scale cancelled")));
        if (failure === "cpu") limits.maxCpuMs = -1;
        return Reflect.construct(target, args);
      }
    }));
    await assert.rejects(scalePlanarYuv(frame, 64, 64, "yuv420p", "bicubic", budget, controller.signal, 1),
      failure === "memory" ? /maxMemoryBytes/ : failure === "cancel" ? /scale cancelled/ : /maxCpuMs/);
    if (failure === "memory") assert.equal(arrays.mock.callCount(), 0);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}
