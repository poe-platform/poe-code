import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { parseXmedianOptions, xmedian } from "./xmedian.js";

function inputs(width = 1): MediaVideoFrame[][] {
  return [4, 3, 3].map((rate, input) => Array.from({ length: 4 }, (_, index) => {
    const data = new Uint8Array(width * width * 4);
    const pixels = new Uint8Array(width * width * 3).fill(input === 2 ? 245 : 20 + input * 100 + index);
    return { width, height: width, data, ptsSeconds: index / rate, durationSeconds: 1 / rate, keyframe: true,
      native: { pixels, rgba: data, width, height: width, format: 5, colorspace: 5, fullRange: 0 } };
  }));
}

it("merges all input timestamps for both sync modes, including disabled planes", async () => {
  for (const mode of ["", "ts_sync_mode=default", "ts_sync_mode=nearest", "ts_sync_mode=0", "ts_sync_mode=1"]) {
    const source = inputs();
    const before = structuredClone(source);
    const minimum = await xmedian(source, parseXmedianOptions(`${mode}${mode ? ":" : ""}percentile=0.25`), new MediaBudgetTracker());
    const middle = await xmedian(source, parseXmedianOptions(`${mode}${mode ? ":" : ""}planes=0`), new MediaBudgetTracker());
    assert.deepEqual(minimum.map(frame => frame.ptsSeconds), [0, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4, 1]);
    assert.deepEqual(minimum.map(frame => frame.native!.pixels[0]), [20, 21, 21, 22, 22, 23, 23]);
    assert.deepEqual(middle.map(frame => frame.native!.pixels[0]), [120, 120, 121, 121, 122, 122, 123]);
    assert.deepEqual(source, before);
  }
  for (const value of ["unknown", "-1", "2", "0.5", "NaN", ""]) {
    assert.throws(() => parseXmedianOptions(`ts_sync_mode=${value}`), /xmedian:/);
  }
});

it("charges all mixed-rate output frames and reserves cursor and conversion scratch", async () => {
  const source = inputs(16);
  const retained = 7 * 16 * 16 * 7;
  const limit = retained + 16 * 16 * 7 + 128 + 3 * 5;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: limit, maxFrames: 7 });
  const output = await xmedian(source, parseXmedianOptions(""), budget);
  assert.equal(output.length, 7);
  assert.equal(budget.getStats().decodedFrames, 7);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
  assert.equal(budget.getStats().peakMemoryBytes, limit);
  for (const limits of [{ maxMemoryBytes: 14 }, { maxMemoryBytes: limit - 1 }, { maxFrames: 6 }, { maxPixelsPerFrame: 255 }]) {
    const limited = new MediaBudgetTracker(limits);
    await assert.rejects(xmedian(source, parseXmedianOptions(""), limited), /maxMemoryBytes|maxFrames|maxPixelsPerFrame/);
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
});

it("honors cancellation and CPU limits while merging timestamps", async () => {
  for (const planes of [0, 7]) {
    const source = inputs(64);
    const controller = new AbortController();
    const reason = new Error("cancel mixed median");
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 4) controller.abort(reason); };
    await assert.rejects(xmedian(source, parseXmedianOptions(`planes=${planes}`), budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    checks = 0;
    budget.checkCpu = () => { if (++checks === 4) throw new Error("CPU limit"); };
    await assert.rejects(xmedian(source, parseXmedianOptions(`planes=${planes}`), budget), /CPU limit/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
