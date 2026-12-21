import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { guided } from "./guided.js";

function frame() {
  const width = 8, height = 8;
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 13) % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
}

it("bounds self-guided live buffers and retains independent frames with unchanged metadata", async () => {
  const source = frame(), size = source.width * source.height;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 38 * size });
  const output = await guided([source, source], undefined, "radius=4:planes=6", budget);
  assert.equal(budget.getStats().currentMemoryBytes, 14 * size);
  assert.equal(budget.getStats().peakMemoryBytes, 38 * size);
  for (const result of output) {
    assert.equal(result.ptsSeconds, source.ptsSeconds);
    assert.equal(result.durationSeconds, source.durationSeconds);
    assert.equal(result.native!.colorspace, source.native.colorspace);
    assert.equal(result.native!.rgba, result.data);
    assert.deepEqual(result.native!.pixels.subarray(0, size), source.native.pixels.subarray(0, size));
  }
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  for (const maxMemoryBytes of [24 * size - 1, 31 * size - 1, 38 * size - 1]) {
    const limited = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(guided([source, source], undefined, "", limited), /maxMemoryBytes/);
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU and cancellation inside self-guided neighborhoods and releases buffers", async () => {
  for (const stop of [3, 100, 120]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop self-guidance");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks !== stop) return;
      if (cancel) setImmediate(() => controller.abort(reason));
      else throw reason;
    };
    await assert.rejects(guided([frame()], undefined, "radius=20", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
