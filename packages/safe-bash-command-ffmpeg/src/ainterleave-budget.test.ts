import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { interleaveAudio, parseAinterleaveInputs } from "./audio-ainterleave.js";

const track = parseWav(encodeWav({ sampleRate: 8000,
  channels: [Float64Array.of(0.25, 0.5), Float64Array.of(-0.25, -0.5)] })).tracks[0]!;

it("accepts the input-count alias and rejects invalid counts", () => {
  assert.equal(parseAinterleaveInputs("ainterleave"), 2);
  assert.equal(parseAinterleaveInputs("ainterleave=nb_inputs=3:duration=longest"), 3);
  assert.equal(parseAinterleaveInputs("ainterleave=n=1"), 1);
  for (const count of ["0", "-1", "NaN", "2147483648"]) {
    assert.throws(() => parseAinterleaveInputs(`ainterleave=n=${count}`));
  }
});

it("orders stereo packets by timestamp and retains input order for ties", async () => {
  const later = { ...track, samples: track.samples.map(sample => ({ ...sample, pts: 8 })) };
  const output = await interleaveAudio([later, track, track], new MediaBudgetTracker());
  assert.deepEqual(output.samples.map(sample => sample.pts), [0, 0, 1000]);
  assert.deepEqual(output.decodedAudio!.channelData.map(channel => Array.from(channel)), [
    [0.25, 0.5, 0.25, 0.5, 0.25, 0.5], [-0.25, -0.5, -0.25, -0.5, -0.25, -0.5]
  ]);
});

for (const limits of [{ maxMemoryBytes: 1 }, { maxSamplesPerTrack: 3 }, { maxDurationSeconds: 0.0004 }]) {
  it(`bounds interleaved output with ${Object.keys(limits)[0]}`, async () => {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(interleaveAudio([track, track], budget), { limitName: Object.keys(limits)[0] });
  });
}

it("honors cancellation before allocating output", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("stop");
  await assert.rejects(interleaveAudio([track], budget, AbortSignal.abort(reason)), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

for (const cancel of [false, true]) {
  it(`checks ${cancel ? "cancellation" : "CPU"} while copying each channel`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop channel copy");
    let channelChecks = 0;
    // Stop on the second channel, after the first channel has already been copied.
    budget.checkCpu = () => {
      if (budget.getStats().currentMemoryBytes > 200 && ++channelChecks === 2) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(interleaveAudio([track], budget, controller.signal), error => error === reason);
  });
}
