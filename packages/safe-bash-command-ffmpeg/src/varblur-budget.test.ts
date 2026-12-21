import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { varblur } from "./varblur.js";

function frame(width = 128, height = 128) {
  const pixels = new Uint8Array(width * height).fill(37);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
}

it("rejects mismatched geometry, timing, and native pixel formats", async () => {
  const input = frame(4, 4);
  for (const other of [frame(2, 8), { ...input, ptsSeconds: 1.5 }, { ...input, durationSeconds: 0.5 },
    { ...input, native: { ...input.native, format: 30 } },
    { ...input, native: { ...input.native, rgba: new Uint8Array(64) } }]) {
    await assert.rejects(varblur([input], [other], "", new MediaBudgetTracker()), /varblur:/);
  }
});

it("releases scratch between frames and retains independent output pixels", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 14 * 128 * 128 });
  const output = await varblur([input, input], [input, input], "", budget);
  assert.equal(budget.getStats().peakMemoryBytes, 14 * 128 * 128);
  assert.equal(budget.getStats().currentMemoryBytes, 10 * 128 * 128);
  for (const result of output) {
    assert.deepEqual(result.native!.pixels, input.native.pixels);
    assert.notEqual(result.native!.pixels, input.native.pixels);
    assert.equal(result.ptsSeconds, input.ptsSeconds);
    assert.equal(result.durationSeconds, input.durationSeconds);
  }
});

it("checks CPU during both summed-area construction and rendering", async () => {
  const input = frame();
  for (const stop of [3, 6]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("pixel budget exhausted");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(varblur([input], [input], "", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 5 * 128 * 128);
  }
});

it("yields for cancellation within a frame and releases scratch", async () => {
  const input = frame();
  const controller = new AbortController();
  const reason = new Error("stop varblur");
  const budget = new MediaBudgetTracker();
  let timer: ReturnType<typeof setTimeout> | undefined;
  budget.checkCpu = () => { timer ??= setTimeout(() => controller.abort(reason), 0); };
  try {
    await assert.rejects(varblur([input], [input], "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 5 * 128 * 128);
  } finally { clearTimeout(timer); }
});
