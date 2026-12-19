import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { scaleNeighborGray16 } from "./scale.js";

const data = new Uint8Array(4 * 4 * 4);
const frame: MediaVideoFrame = {
  width: 4, height: 4, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
  native: { width: 4, height: 4, format: 30, colorspace: 2, fullRange: 1, pixels: new Uint8Array(4 * 4 * 2), rgba: data }
};

it("charges only the two live scaled buffers", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 8 * 6 * 6 });
  const scaled = await scaleNeighborGray16(frame, 8, 6, budget);
  assert.ok(scaled?.native);
  assert.equal(budget.getStats().currentMemoryBytes, scaled.data.byteLength + scaled.native.pixels.byteLength);
  assert.equal(scaled.ptsSeconds, frame.ptsSeconds);
  assert.equal(scaled.durationSeconds, frame.durationSeconds);
});

it("rejects insufficient memory before allocating either scaled buffer", async t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 8 * 6 * 6 - 1 });
  const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  await assert.rejects(scaleNeighborGray16(frame, 8, 6, budget), /maxMemoryBytes/);
  assert.equal(arrays.mock.callCount(), 0);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const failure of ["allocation", "cancel", "cpu"]) {
  it(`releases neighbor scale buffers on ${failure}`, async t => {
    const limits = { maxCpuMs: Infinity };
    const budget = new MediaBudgetTracker(limits);
    const controller = new AbortController();
    t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (failure === "allocation") throw new Error("allocation failed");
        if (failure === "cancel") queueMicrotask(() => controller.abort(new Error("scale cancelled")));
        if (failure === "cpu") limits.maxCpuMs = -1;
        return Reflect.construct(target, args);
      }
    }));
    await assert.rejects(scaleNeighborGray16(frame, 64, 32, budget, controller.signal),
      failure === "allocation" ? /allocation failed/ : failure === "cancel" ? /scale cancelled/ : /maxCpuMs/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}
