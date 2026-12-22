import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { scaleNeighborYuv } from "./scale-neighbor-yuv.js";

const data = new Uint8Array(4 * 4 * 4);
const frame: MediaVideoFrame = {
  width: 4, height: 4, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
  native: { width: 4, height: 4, rgba: data, pixels: new Uint8Array(24).fill(128),
    format: 0, colorspace: 5, fullRange: 0 }
};

it("reserves planar output, RGBA preview, and conversion scratch before allocation", async t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 });
  budget.allocateMemory(16);
  const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(scaleNeighborYuv(frame, 8, 6, budget), /maxMemoryBytes/);
  assert.equal(arrays.mock.callCount(), 0);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});

it("releases conversion scratch and retains only live output buffers", async () => {
  const outputBytes = 72 + 8 * 6 * 4;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 + 2 * outputBytes + 128 });
  budget.allocateMemory(16);
  const output = (await scaleNeighborYuv(frame, 8, 6, budget))!;
  assert.equal(budget.getStats().currentMemoryBytes, 16 + outputBytes);
  assert.equal(budget.getStats().peakMemoryBytes, 16 + 2 * outputBytes + 128);
  assert.equal(output.native!.rgba, output.data);
  assert.equal(output.native!.pixels.length, 72);
  assert.equal(output.ptsSeconds, 0.25);
  assert.equal(output.durationSeconds, 0.25);
  assert.equal(output.keyframe, true);
  assert.equal(output.native!.colorspace, 5);
  assert.equal(output.native!.fullRange, 0);
});

for (const failure of ["allocation", "cancel", "cpu"] as const) {
  it(`releases every reservation after ${failure}`, async t => {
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
    await assert.rejects(scaleNeighborYuv(frame, 64, 64, budget, controller.signal),
      failure === "allocation" ? /allocation failed/ : failure === "cancel" ? /scale cancelled/ : /maxCpuMs/);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}

it("ignores stale retained pixels after an RGBA edit", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  assert.equal(await scaleNeighborYuv({ ...frame, data: new Uint8Array(data) }, 8, 6, budget), undefined);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("admits expanded chroma and converter scratch before allocating unchanged-size YUV444", async t => {
  const outputBytes = 4 * 4 * 7;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 + 2 * outputBytes + 128 - 1 });
  budget.allocateMemory(16);
  const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(scaleNeighborYuv(frame, 4, 4, budget, undefined, 5), /maxMemoryBytes/);
  assert.equal(arrays.mock.callCount(), 0);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});

it("retains expanded chroma and releases its conversion scratch", async () => {
  const outputBytes = 4 * 4 * 7;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2 * outputBytes + 128 });
  const output = (await scaleNeighborYuv(frame, 4, 4, budget, undefined, 5))!;
  assert.equal(budget.getStats().currentMemoryBytes, outputBytes);
  assert.equal(budget.getStats().peakMemoryBytes, 2 * outputBytes + 128);
  assert.equal(output.native!.format, 5);
  assert.equal(output.native!.pixels.length, 48);
  assert.equal(output.native!.rgba, output.data);
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
});
