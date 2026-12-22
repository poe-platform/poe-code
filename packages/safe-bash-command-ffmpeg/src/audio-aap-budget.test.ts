import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaTrack } from "@poe-code/mp4-ast";
import { affineProjectionAudio } from "./audio-aap.js";

function track(length = 64, channels = 1): MediaTrack {
  return { id: 1, type: "audio", handlerType: "soun", language: "und", enabled: true,
    codecDescriptions: [], timescale: 8000, duration: length,
    samples: [{ data: new Uint8Array(0), size: 0, pts: 16, dts: 16, cts: 0,
      duration: length, isKeyframe: true, sampleDescriptionIndex: 1 }],
    decodedAudio: { sampleRate: 8000, channels,
      channelData: Array.from({ length: channels }, () => new Float64Array(length).fill(0.25)) }
  };
}

for (const order of [4, 8, 16]) {
  it(`reserves order=${order} state before output; releases scratch on success`, async () => {
    // Order-sized coefficients and history, four matrix entries, one 64-sample
    // output channel and one packet, all reserved before their allocations.
    const scratch = (2 * order + 1 + 4) * 8;
    const retained = 64 * 8 + 96;
    for (const maxMemoryBytes of [scratch - 1, scratch + 64 * 8 - 1, scratch + retained - 1]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes });
      await assert.rejects(affineProjectionAudio(track(), track(), `aap=order=${order}:precision=double`, budget),
        { limitName: "maxMemoryBytes" });
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
    const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + retained });
    const output = await affineProjectionAudio(track(), track(), `aap=order=${order}:precision=double`, budget);
    assert.equal(budget.getStats().peakMemoryBytes, scratch + retained);
    assert.equal(budget.getStats().currentMemoryBytes, retained);
    assert.equal(output.samples[0]!.pts, 16);
    assert.equal(output.duration, 64);
  });
}

it("resets coefficients per channel and stops at the shorter input", async () => {
  const first = track(64, 2), desired = track(32, 2);
  const output = await affineProjectionAudio(first, desired, "aap=mu=0.5:precision=double", new MediaBudgetTracker());
  assert.equal(output.duration, 32);
  assert.equal(output.samples[0]!.duration, 32);
  assert.equal(output.decodedAudio!.channelData[0]!.length, 32);
  assert.deepEqual(output.decodedAudio!.channelData[0], output.decodedAudio!.channelData[1]);
  assert.ok(first.decodedAudio!.channelData[0]!.every(value => value === 0.25));
});

for (const limits of [{ maxSamplesPerTrack: 63 }, { maxDurationSeconds: 0.001 }]) {
  it(`checks ${Object.keys(limits)[0]} before allocation`, async () => {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(affineProjectionAudio(track(), track(), "aap", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  });
}

for (const order of [1, 32767]) {
  it(`charges work and cooperates with cancellation at order=${order}`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop aap");
    let checks = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => { if (++checks === 3) timer = setImmediate(() => controller.abort(reason)); };
    try {
      await assert.rejects(affineProjectionAudio(track(8192), track(8192), `aap=order=${order}`,
        budget, controller.signal), error => error === reason);
      assert.ok(checks >= 3);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    } finally { clearImmediate(timer); }
  });
}

it("checks CPU during a single large projection and releases failed output", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("aap CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw reason; };
  await assert.rejects(affineProjectionAudio(track(1), track(1), "aap=order=32767", budget), error => error === reason);
  assert.equal(checks, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
