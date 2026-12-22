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

for (const [format, algorithm, planeBytes, nativeFormat, sourceFormat] of [
  ["yuv420p", "lanczos", 384, 0, 5], ["yuv444p", "bilinear", 768, 5, 5],
  ["yuv420p", "bicubic", 384, 0, 0]
] as const) {
  const source = { ...frame, native: { ...frame.native!, format: sourceFormat,
    pixels: new Uint8Array(sourceFormat === 0 ? 96 : 192).fill(128) } };
  it(`${format} admits all scale buffers before allocating and unwinds a denied reservation`, async t => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 });
    budget.allocateMemory(16);
    const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
    await assert.rejects(scalePlanarYuv(source, 16, 16, format, algorithm, budget), /maxMemoryBytes/);
    assert.equal(arrays.mock.callCount(), 0);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });

  it(`${format} releases scaling scratch and retains native planes, RGBA and frame metadata`, async () => {
    const budget = new MediaBudgetTracker();
    const output = (await scalePlanarYuv(source, 16, 16, format, algorithm, budget))!;
    assert.equal(budget.getStats().currentMemoryBytes, 16 * 16 * 4 + planeBytes);
    assert.equal(output.native!.rgba, output.data);
    assert.equal(output.native!.pixels.length, planeBytes);
    assert.equal(output.native!.format, nativeFormat);
    assert.equal(output.ptsSeconds, frame.ptsSeconds);
    assert.equal(output.durationSeconds, frame.durationSeconds);
    assert.equal(output.keyframe, frame.keyframe);
    assert.equal(output.native!.colorspace, frame.native!.colorspace);
    assert.equal(output.native!.fullRange, frame.native!.fullRange);
  });

  for (const failure of ["allocation", "cancel", "cpu"] as const) {
    it(`${format} releases scaling reservations after ${failure}`, async t => {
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
      await assert.rejects(scalePlanarYuv(source, 64, 64, format, algorithm, budget, controller.signal),
        failure === "allocation" ? /allocation failed/ : failure === "cancel" ? /scale cancelled/ : /maxCpuMs/);
      assert.equal(budget.getStats().currentMemoryBytes, 16);
    });
  }
}

it("does not use stale native planes after an RGBA edit", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  assert.equal(await scalePlanarYuv({ ...frame, data: new Uint8Array(data) }, 16, 16, "yuv420p", "area", budget), undefined);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
