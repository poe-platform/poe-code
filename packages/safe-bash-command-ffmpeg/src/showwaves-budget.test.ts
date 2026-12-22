import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { renderShowwaves } from "./showwaves.js";

const audio = { sampleRate: 8000, channels: 1, channelData: [new Float32Array(96).fill(-0.5)] };
const spec = "showwaves=s=8x16:r=250:scale=log:mode=point:draw=full";

it("checks waveform dimensions before allocating frame storage", async () => {
  const budget = new MediaBudgetTracker({ maxPixelsPerFrame: 127 });
  budget.allocateMemory = () => assert.fail("allocated before checking dimensions");
  await assert.rejects(renderShowwaves(audio, spec, budget), { limitName: "maxPixelsPerFrame" });
});

it("reserves waveform storage and releases it on limit failure", async () => {
  for (const limits of [{ maxMemoryBytes: 3 }, { maxMemoryBytes: 643 }, { maxMemoryBytes: 1283 },
    { maxFrames: 2 }, { maxSamplesPerTrack: 95 }, { maxDurationSeconds: 0.01 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(renderShowwaves(audio, spec, budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("retains only output frames without copying an audio window", async () => {
  const budget = new MediaBudgetTracker();
  const output = await renderShowwaves(audio, spec, budget);
  assert.equal(output.decodedVideoFrames!.length, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 3 * (512 + 128));
  assert.equal(budget.getStats().peakMemoryBytes, 3 * (512 + 128) + 4);
});

for (const cancel of [false, true]) {
  it(`honors ${cancel ? "cancellation" : "CPU limits"} inside a large waveform window`, async () => {
    const input = { ...audio, sampleRate: 32768, channelData: [new Float32Array(32768)] };
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop waveform");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(renderShowwaves(input, "showwaves=s=8x16:r=1:scale=sqrt", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

it("honors cancellation before reserving waveform memory", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("already cancelled");
  controller.abort(reason);
  await assert.rejects(renderShowwaves(audio, spec, budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});
