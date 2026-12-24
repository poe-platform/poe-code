import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { scaleNeighborRgba } from "./scale-neighbor-rgba.js";

const frame: MediaVideoFrame = {
  width: 16, height: 16, data: new Uint8Array(1024),
  ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true
};

it("reserves the RGBA output before allocating it", async t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 });
  budget.allocateMemory(16);
  const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(scaleNeighborRgba(frame, 32, 32, budget), /maxMemoryBytes/);
  assert.equal(arrays.mock.callCount(), 0);
  assert.equal(budget.getStats().currentMemoryBytes, 16);
});

it("retains only the output reservation and preserves frame timing", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 + 4096 });
  budget.allocateMemory(16);
  const result = await scaleNeighborRgba(frame, 32, 32, budget);
  assert.equal(budget.getStats().currentMemoryBytes, 16 + 4096);
  assert.equal(budget.getStats().peakMemoryBytes, 16 + 4096);
  assert.equal(result.ptsSeconds, frame.ptsSeconds);
  assert.equal(result.durationSeconds, frame.durationSeconds);
  assert.equal(result.keyframe, frame.keyframe);
});

for (const inputSize of [16, 128]) for (const failure of ["allocation", "cancel", "cpu"] as const) {
  it(`releases the ${inputSize} to 64 output reservation after ${failure}`, async t => {
    const limits = { maxCpuMs: Infinity };
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(16);
    const controller = new AbortController();
    const input = { ...frame, width: inputSize, height: inputSize, data: new Uint8Array(inputSize * inputSize * 4) };
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (failure === "allocation") throw new Error("allocation failed");
        if (failure === "cancel") queueMicrotask(() => controller.abort(new Error("scale cancelled")));
        if (failure === "cpu") limits.maxCpuMs = -1;
        return Reflect.construct(target, args);
      }
    }));
    await assert.rejects(scaleNeighborRgba(input, 64, 64, budget, controller.signal),
      failure === "allocation" ? /allocation failed/ : failure === "cancel" ? /scale cancelled/ : /maxCpuMs/);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  });
}
