import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { interleaveAudio, parseAinterleaveOptions } from "./audio-ainterleave.js";

const track = parseWav(encodeWav({ sampleRate: 8000,
  channels: [Float64Array.of(0.25, 0.5), Float64Array.of(-0.25, -0.5)] })).tracks[0]!;

it("accepts the input-count alias and rejects invalid counts", () => {
  assert.equal(parseAinterleaveOptions("ainterleave").count, 2);
  assert.equal(parseAinterleaveOptions("ainterleave=nb_inputs=3:duration=longest").count, 3);
  assert.equal(parseAinterleaveOptions("ainterleave=n=1").count, 1);
  for (const count of ["0", "-1", "NaN", "2147483648"]) {
    assert.throws(() => parseAinterleaveOptions(`ainterleave=n=${count}`));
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

it("parses shortest duration aliases and rejects unknown modes", () => {
  for (const filter of ["ainterleave=2:shortest", "ainterleave=n=2:duration=1", "ainterleave=duration=shortest"]) {
    assert.deepEqual(parseAinterleaveOptions(filter), { count: 2, shortest: true });
  }
  assert.deepEqual(parseAinterleaveOptions("ainterleave=duration=shortest:duration=longest"), { count: 2, shortest: false });
  for (const duration of ["invalid", "2", "-1", ""]) {
    assert.throws(() => parseAinterleaveOptions(`ainterleave=duration=${duration}`));
  }
});

for (const reverse of [false, true]) {
  it(`stops at the first exhausted input, including equal timestamps (reverse=${reverse})`, async () => {
    const longer = { ...track, samples: [
      { ...track.samples[0]!, pts: 0, duration: 2 },
      { ...track.samples[0]!, pts: 2, duration: 2 }
    ], decodedAudio: { ...track.decodedAudio!, channelData: [
      Float64Array.of(0.75, 1, -1, -0.75), Float64Array.of(-0.75, -1, 1, 0.75)
    ] } };
    const output = await interleaveAudio(reverse ? [track, longer] : [longer, track], new MediaBudgetTracker(), undefined, true);
    assert.deepEqual(output.decodedAudio!.channelData.map(channel => Array.from(channel)), reverse
      ? [[0.25, 0.5], [-0.25, -0.5]] : [[0.75, 1, 0.25, 0.5], [-0.75, -1, -0.25, -0.5]]);
    assert.equal(output.duration, (reverse ? 2 : 4) * 1000000 / 8000);
    assert.deepEqual(output.samples.map(sample => sample.pts), reverse ? [0] : [0, 0]);
  });
}

it("emits no packets when any shortest input is empty", async () => {
  const empty = { ...track, samples: [], decodedAudio: { ...track.decodedAudio!,
    channelData: [new Float64Array(0), new Float64Array(0)] } };
  const output = await interleaveAudio([track, empty], new MediaBudgetTracker(), undefined, true);
  assert.equal(output.duration, 0);
  assert.deepEqual(output.samples, []);
  assert.ok(output.decodedAudio!.channelData.every(channel => channel.length === 0));
});

it("retains memory and cancellation checks in shortest mode", async () => {
  await assert.rejects(interleaveAudio([track, track], new MediaBudgetTracker({ maxMemoryBytes: 1 }), undefined, true),
    { limitName: "maxMemoryBytes" });
  const reason = new Error("stop shortest");
  await assert.rejects(interleaveAudio([track, track], new MediaBudgetTracker(), AbortSignal.abort(reason), true), error => error === reason);
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { if (budget.getStats().currentMemoryBytes > 0) throw reason; };
  await assert.rejects(interleaveAudio([track, track], budget, undefined, true), error => error === reason);
});
