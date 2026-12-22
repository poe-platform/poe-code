import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { scaleYuv444 } from "./scale-yuv444.js";

const data = new Uint8Array(8 * 8 * 4);
const frame: MediaVideoFrame = {
  width: 8, height: 8, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
  native: { width: 8, height: 8, rgba: data, pixels: new Uint8Array(192).fill(128),
    format: 5, colorspace: 5, fullRange: 0 }
};

it("admits all scale buffers before allocating and unwinds a denied reservation", async t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 });
  budget.allocateMemory(16);
  const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(scaleYuv444(frame, 16, 16, "yuv420p", "lanczos", budget), /maxMemoryBytes/);
  assert.equal(arrays.mock.callCount(), 0);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});

it("releases scaling scratch and retains native planes, RGBA and frame metadata", async () => {
  const budget = new MediaBudgetTracker();
  const output = (await scaleYuv444(frame, 16, 16, "yuv420p", "area", budget))!;
  assert.equal(budget.getStats().currentMemoryBytes, 16 * 16 * 4 + 384);
  assert.equal(output.native!.rgba, output.data);
  assert.equal(output.native!.pixels.length, 384);
  assert.equal(output.native!.format, 0);
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
  assert.equal(output.keyframe, frame.keyframe);
  assert.equal(output.native!.colorspace, frame.native!.colorspace);
  assert.equal(output.native!.fullRange, frame.native!.fullRange);
});

for (const failure of ["allocation", "cancel", "cpu"] as const) {
  it(`releases scaling reservations after ${failure}`, async t => {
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
    await assert.rejects(scaleYuv444(frame, 64, 64, "yuv422p", "lanczos", budget, controller.signal),
      failure === "allocation" ? /allocation failed/ : failure === "cancel" ? /scale cancelled/ : /maxCpuMs/);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}

it("does not use stale native planes after an RGBA edit", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  assert.equal(await scaleYuv444({ ...frame, data: new Uint8Array(data) }, 16, 16, "yuv420p", "area", budget), undefined);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
