import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { zscaleFrame } from "./zscale.js";

const data = new Uint8Array(24 * 16 * 4);
const frame: MediaVideoFrame = {
  width: 24, height: 16, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
  native: { width: 24, height: 16, rgba: data, pixels: new Uint8Array(24 * 16 * 3).fill(128),
    format: 5, colorspace: 5, fullRange: 0 }
};

for (const limits of [{ maxMemoryBytes: 16 }, { maxPixelsPerFrame: 95 }, { maxFrames: 0 }]) {
  it(`admits zscale work before allocating: ${Object.keys(limits)[0]}`, async t => {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(16);
    const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
    const scratch = t.mock.method(globalThis, "Float64Array", new Proxy(Float64Array, {}));
    await assert.rejects(zscaleFrame(frame, 12, 8, false, budget), { limitName: Object.keys(limits)[0] });
    assert.equal(arrays.mock.callCount(), 0);
    assert.equal(scratch.mock.callCount(), 0);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}

it("reuses one zscale scratch plane and retains only output buffers and metadata", async t => {
  const budget = new MediaBudgetTracker();
  const scratch = t.mock.method(globalThis, "Float64Array", new Proxy(Float64Array, {}));
  const output = await zscaleFrame(frame, 12, 8, false, budget);
  assert.equal(scratch.mock.calls.filter(call => call.result?.length === 12 * 16).length, 1);
  assert.equal(budget.getStats().currentMemoryBytes, 12 * 8 * 7);
  assert.equal(output.native!.rgba, output.data);
  assert.deepEqual(output.native!.pixels, new Uint8Array(12 * 8 * 3).fill(128));
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
  assert.equal(output.keyframe, frame.keyframe);
  assert.equal(output.native!.colorspace, frame.native!.colorspace);
  assert.equal(output.native!.fullRange, frame.native!.fullRange);
});

for (const failure of ["allocation", "cancel", "cpu"] as const) {
  it(`releases zscale reservations after ${failure}`, async t => {
    const limits = { maxCpuMs: Infinity };
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(16);
    const controller = new AbortController();
    t.mock.method(globalThis, "Float64Array", new Proxy(Float64Array, {
      construct(target, args) {
        if (failure === "allocation") throw new Error("allocation failed");
        if (failure === "cancel") queueMicrotask(() => controller.abort(new Error("zscale cancelled")));
        if (failure === "cpu") limits.maxCpuMs = -1;
        return Reflect.construct(target, args);
      }
    }));
    await assert.rejects(zscaleFrame(frame, 12, 8, false, budget, controller.signal),
      failure === "allocation" ? /allocation failed/ : failure === "cancel" ? /zscale cancelled/ : /maxCpuMs/);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}

it("rejects cancellation before processing the next frame", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  await zscaleFrame(frame, 12, 8, false, budget, controller.signal);
  const stats = budget.getStats();
  controller.abort(new Error("cancel next frame"));
  await assert.rejects(zscaleFrame(frame, 12, 8, false, budget, controller.signal), /cancel next frame/);
  assert.equal(budget.getStats().currentMemoryBytes, stats.currentMemoryBytes);
  assert.equal(budget.getStats().decodedFrames, stats.decodedFrames);
});

it("rejects stale native planes after an RGBA edit", async () => {
  await assert.rejects(zscaleFrame({ ...frame, data: new Uint8Array(data) }, 12, 8, false, new MediaBudgetTracker()),
    /requires native yuv444p/);
});
