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

for (const [order, projection, doubleScratch] of [[4, 2, 184], [8, 2, 248], [16, 2, 376], [16, 3, 488]] as const) {
  for (const [precision, bytes] of [["double", 8], ["float", 4]] as const) {
    it(`reserves and releases order=${order}, ${projection}-row ${precision} scratch across stereo channels`, async () => {
      // History, coefficients, Gram/inverse matrices, residuals and weights;
      // two integer row maps. Scratch is shared by both output channels.
      const rowBytes = 2 * projection * 4;
      const scratch = (doubleScratch - rowBytes) / 8 * bytes + rowBytes;
      const retained = 64 * 2 * bytes + 96;
      const filter = `aap=order=${order}:projection=${projection}:precision=${precision}`;
      for (const maxMemoryBytes of [scratch - 1, scratch + 64 * 2 * bytes - 1, scratch + retained - 1]) {
        const budget = new MediaBudgetTracker({ maxMemoryBytes });
        await assert.rejects(affineProjectionAudio(track(64, 2), track(64, 2), filter, budget),
          { limitName: "maxMemoryBytes" });
        assert.equal(budget.getStats().currentMemoryBytes, 0);
      }
      const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + retained });
      const output = await affineProjectionAudio(track(64, 2), track(64, 2), filter, budget);
      assert.equal(budget.getStats().peakMemoryBytes, scratch + retained);
      assert.equal(budget.getStats().currentMemoryBytes, retained);
      assert.equal(output.samples[0]!.pts, 16);
      assert.equal(output.duration, 64);
    });
  }
}

it("resets coefficients per channel and stops at the shorter input", async () => {
  const first = track(64, 2), desired = track(32, 2);
  const output = await affineProjectionAudio(first, desired, "aap=projection=3:mu=0.5:precision=double", new MediaBudgetTracker());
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

for (const [order, projection] of [[1, 2], [32767, 2], [1, 3], [32767, 3]]) {
  it(`charges work and cooperates with cancellation at order=${order}, projection=${projection}`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop aap");
    let checks = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => { if (++checks === 3) timer = setImmediate(() => controller.abort(reason)); };
    try {
      await assert.rejects(affineProjectionAudio(track(8192), track(8192), `aap=order=${order}:projection=${projection}`,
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
  await assert.rejects(affineProjectionAudio(track(1), track(1), "aap=order=1024:projection=3", budget), error => error === reason);
  assert.equal(checks, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("charges the additional Gram products for three-row projection", async () => {
  const checks: number[] = [];
  for (const projection of [2, 3]) {
    let count = 0;
    const budget = new MediaBudgetTracker();
    budget.checkCpu = () => { count++; };
    await affineProjectionAudio(track(1), track(1), `aap=order=1024:projection=${projection}`, budget);
    checks.push(count);
  }
  assert.ok(checks[1]! > checks[0]!);
});
