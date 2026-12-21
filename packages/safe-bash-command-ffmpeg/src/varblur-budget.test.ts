import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { varblur } from "./varblur.js";

function frame(width = 128, height = 128, format = 8) {
  const pixels = new Uint8Array(width * height * (format === 8 ? 1 : 3)).fill(37);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 0, fullRange: 1 } };
}

it("rejects mismatched geometry, timing, and native pixel formats", async () => {
  const input = frame(4, 4);
  for (const other of [frame(2, 8), frame(4, 4, 5), { ...input, ptsSeconds: 1.5 }, { ...input, durationSeconds: 0.5 },
    { ...input, native: { ...input.native, format: 30 } },
    { ...input, native: { ...input.native, rgba: new Uint8Array(64) } }]) {
    await assert.rejects(varblur([input], [other], "", new MediaBudgetTracker()), /varblur:/);
  }
});

for (const format of [8, 5]) it(`releases scratch between frames and retains independent output pixels (${format})`, async () => {
  const input = frame(128, 128, format);
  const retainedBytes = input.native.pixels.length + input.data.length;
  const peakBytes = 2 * retainedBytes + 4 * 128 * 128;
  await assert.rejects(varblur([input, input], [input, input], "", new MediaBudgetTracker({ maxMemoryBytes: peakBytes - 1 })),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peakBytes });
  const output = await varblur([input, input], [input, input], "", budget);
  assert.equal(budget.getStats().peakMemoryBytes, peakBytes);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * retainedBytes);
  for (const result of output) {
    assert.deepEqual(result.native!.pixels, input.native.pixels);
    assert.notEqual(result.native!.pixels, input.native.pixels);
    assert.equal(result.ptsSeconds, input.ptsSeconds);
    assert.equal(result.durationSeconds, input.durationSeconds);
  }
});

for (const format of [8, 5]) it(`checks CPU during summed-area construction and rendering (${format})`, async () => {
  const input = frame(128, 128, format);
  for (const stop of [3, 6]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("pixel budget exhausted");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(varblur([input], [input], "", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, input.native.pixels.length + input.data.length);
  }
});

for (const format of [8, 5]) it(`yields for cancellation within a frame and releases scratch (${format})`, async () => {
  const input = frame(128, 128, format);
  const controller = new AbortController();
  const reason = new Error("stop varblur");
  const budget = new MediaBudgetTracker();
  let timer: ReturnType<typeof setTimeout> | undefined;
  budget.checkCpu = () => { timer ??= setTimeout(() => controller.abort(reason), 0); };
  try {
    await assert.rejects(varblur([input], [input], "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, input.native.pixels.length + input.data.length);
  } finally { clearTimeout(timer); }
});

it("bounds YUV rendering scratch separately from the summed-area buffer", async () => {
  const input = frame(8, 8, 5);
  const peakBytes = 64 * 7 + 64 * 14 + 128;
  await assert.rejects(varblur([input], [input], "min_r=1:max_r=3", new MediaBudgetTracker({ maxMemoryBytes: peakBytes - 1 })),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peakBytes });
  await varblur([input], [input], "min_r=1:max_r=3", budget);
  assert.equal(budget.getStats().peakMemoryBytes, peakBytes);
  assert.equal(budget.getStats().currentMemoryBytes, 64 * 7);
});
