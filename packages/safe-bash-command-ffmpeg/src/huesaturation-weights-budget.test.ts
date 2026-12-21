import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { huesaturation } from "./huesaturation.js";

const options = "strength=100:saturation=-1:rw=0.25:gw=0.5:bw=0.25";
function frame(size = 1) {
  const data = new Uint8Array(size * 4);
  for (let offset = 0; offset < data.length; offset += 4) data.set([1, 2, 6, 17], offset);
  return { width: size, height: 1, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true };
}

it("reserves each output before allocation and releases rejected frames", async t => {
  const input = frame();
  const arrays = t.mock.method(globalThis, "Uint8Array", new Proxy(Uint8Array, {}));
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 3 });
  await assert.rejects(huesaturation([input], options, budget), { limitName: "maxMemoryBytes" });
  assert.equal(arrays.mock.callCount(), 0);
  arrays.mock.restore();
  const accumulated = new MediaBudgetTracker({ maxMemoryBytes: 8 });
  accumulated.allocateMemory(1);
  await assert.rejects(huesaturation([input, input], options, accumulated), { limitName: "maxMemoryBytes" });
  assert.equal(accumulated.getStats().currentMemoryBytes, 1);
});

it("floors fractional weighted samples, preserves alpha and clocks, and discards stale planes", async () => {
  const input = frame();
  const native = { pixels: new Uint8Array([1, 2, 6]), rgba: input.data, width: 1, height: 1, format: 2, colorspace: 0, fullRange: 1 };
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 8 });
  const output = await huesaturation([{ ...input, native }, input], options, budget);
  for (const filtered of output) {
    assert.deepEqual(filtered.data, new Uint8Array([2, 2, 2, 17]));
    assert.equal(filtered.native, undefined);
    assert.equal(filtered.ptsSeconds, input.ptsSeconds);
    assert.equal(filtered.durationSeconds, input.durationSeconds);
    assert.equal(filtered.keyframe, input.keyframe);
  }
  assert.notEqual(output[0]!.data, output[1]!.data);
  assert.deepEqual(input.data, new Uint8Array([1, 2, 6, 17]));
  assert.equal(budget.getStats().currentMemoryBytes, 8);
});

it("checks sample work within a frame and releases output on CPU failure", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("huesaturation work exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw reason; };
  await assert.rejects(huesaturation([frame(65536)], options, budget), error => error === reason);
  assert.equal(checks, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("yields for cancellation during a frame and preserves the cancellation reason", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop huesaturation");
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(huesaturation([frame(65536)], options, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearImmediate(timer); }
});

it("bounds weighted RGB sample work across frames", async () => {
  const budget = new MediaBudgetTracker({ maxSamplesPerTrack: 5 });
  await assert.rejects(huesaturation([frame(), frame()], options, budget), { limitName: "maxSamplesPerTrack" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
