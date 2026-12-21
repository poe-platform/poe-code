import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { renderAbitscope } from "./abitscope.js";

const audio = { sampleRate: 8000, channels: 1, channelData: [new Float32Array(24).fill(-1)] };
const spec = "abitscope=s=32x4:r=1000:m=trace";

it("checks frame dimensions before reserving canvas storage", async () => {
  const budget = new MediaBudgetTracker({ maxPixelsPerFrame: 100 });
  budget.allocateMemory = () => assert.fail("allocated before checking dimensions");
  await assert.rejects(renderAbitscope(audio, "s16", spec, budget), { limitName: "maxPixelsPerFrame" });
});

it("bounds scratch and retained frames and releases storage on failure", async () => {
  for (const limits of [{ maxMemoryBytes: 643 }, { maxMemoryBytes: 1283 }, { maxFrames: 2 },
    { maxSamplesPerTrack: 23 }, { maxDurationSeconds: 0.002 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(renderAbitscope(audio, "s16", spec, budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("retains only output frames after releasing fixed canvas and counters", async () => {
  const budget = new MediaBudgetTracker();
  const output = await renderAbitscope(audio, "s16", spec, budget);
  assert.equal(output.decodedVideoFrames!.length, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 3 * (32 * 4 * 4 + 128));
  assert.equal(budget.getStats().peakMemoryBytes, 3 * (32 * 4 * 4 + 128) + 32 * 4 * 4 + 128 + 4);
});

for (const phase of ["samples", "raster", "copy"] as const) {
  it(`checks CPU and cancellation during ${phase}`, async () => {
    const input = phase === "samples"
      ? { ...audio, channelData: [new Float32Array(32768)], sampleRate: 32768 } : audio;
    const expression = phase === "samples" ? "abitscope=s=32x4:r=1:m=trace"
      : phase === "raster" ? "abitscope=s=32768x4:r=1000:m=trace" : spec;
    for (const cancel of [false, true]) {
      const budget = new MediaBudgetTracker();
      const controller = new AbortController();
      const reason = new Error(`stop ${phase}`);
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === 2) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(renderAbitscope(input, "s16", expression, budget, controller.signal), error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  });
}

it("honors cancellation before allocating", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("already cancelled");
  controller.abort(reason);
  await assert.rejects(renderAbitscope(audio, "s16", spec, budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});
