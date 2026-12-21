import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { renderAbitscope } from "./abitscope.js";

const audio = { sampleRate: 8000, channels: 2, channelData: [new Float32Array(24).fill(-1), new Float32Array(24)] };
const spec = "abitscope=s=64x64:r=1000:colors=blue|yellow";
const frameBytes = 64 * 64 * 4 + 128;
const scratchBytes = 64 * 64 * 4 + 16 * 8 + 2 * 4;

it("bounds bars dimensions, scratch, samples, duration and retained frames", async () => {
  for (const limits of [{ maxPixelsPerFrame: 4095 }, { maxMemoryBytes: scratchBytes - 1 },
    { maxMemoryBytes: scratchBytes + frameBytes - 1 }, { maxFrames: 2 },
    { maxSamplesPerTrack: 23 }, { maxDurationSeconds: 0.002 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(renderAbitscope(audio, "s16", spec, budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker();
  const output = await renderAbitscope(audio, "s16", spec, budget);
  assert.equal(output.decodedVideoFrames!.length, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 3 * frameBytes);
  assert.equal(budget.getStats().peakMemoryBytes, 3 * frameBytes + scratchBytes);
});

for (const phase of ["clear", "samples", "raster", "copy"] as const) {
  it(`checks bars CPU and cancellation during ${phase}`, async () => {
    const input = phase === "samples"
      ? { sampleRate: 32768, channels: 1, channelData: [new Float32Array(32768)] } : audio;
    const expression = phase === "samples" ? "abitscope=s=64x64:r=1"
      : phase === "raster" ? "abitscope=s=1024x64:r=1000" : spec;
    // Frame admission, then one check per 64 KiB cleared, then sample/raster/copy work.
    const stopAt = phase === "clear" ? 2 : phase === "raster" ? 6 : 3;
    for (const cancel of [false, true]) {
      const budget = new MediaBudgetTracker();
      const controller = new AbortController();
      const reason = new Error(`stop bars ${phase}`);
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === stopAt) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(renderAbitscope(input, "s16", expression, budget, controller.signal), error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  });
}
