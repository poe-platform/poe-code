import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaTrack } from "@poe-code/mp4-ast";
import { recursiveLeastSquaresAudio } from "./audio-arls.js";

function track(length = 64, channels = 1): MediaTrack {
  return { id: 1, type: "audio", handlerType: "soun", language: "und", enabled: true,
    codecDescriptions: [], timescale: 8000, duration: length,
    samples: [{ data: new Uint8Array(0), size: 0, pts: 16, dts: 16, cts: 0,
      duration: length, isKeyframe: true, sampleDescriptionIndex: 1 }],
    decodedAudio: { sampleRate: 8000, channels,
      channelData: Array.from({ length: channels }, () => new Float64Array(length).fill(0.25)) }
  };
}

for (const [order, precision, bytes] of [[4, "float", 4], [8, "float", 4], [16, "double", 8], [17, "double", 8]] as const) {
  it(`reserves padded history at order=${order}; releases scratch on success and failure`, async () => {
    // Covariance matrix, duplicated history, coefficients, projection and gain,
    // one output channel and one packet, reserved before their allocations.
    const scratch = (order * order + 4 * order + Math.ceil(order / 16) * 16) * bytes;
    const retained = 64 * bytes + 96;
    const filter = `arls=order=${order}:precision=${precision}`;
    for (const maxMemoryBytes of [scratch - 1, scratch + 64 * bytes - 1, scratch + retained - 1]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes });
      await assert.rejects(recursiveLeastSquaresAudio(track(), track(), filter, budget),
        { limitName: "maxMemoryBytes" });
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
    const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + retained });
    const output = await recursiveLeastSquaresAudio(track(), track(), filter, budget);
    assert.equal(budget.getStats().peakMemoryBytes, scratch + retained);
    assert.equal(budget.getStats().currentMemoryBytes, retained);
    assert.equal(output.samples[0]!.pts, 16);
    assert.equal(output.duration, 64);
  });
}

it("resets coefficients per channel and stops at the shorter input", async () => {
  const first = track(64, 2), desired = track(32, 2);
  const output = await recursiveLeastSquaresAudio(first, desired, "arls=lambda=0.9375:precision=double", new MediaBudgetTracker());
  assert.equal(output.duration, 32);
  assert.equal(output.samples[0]!.duration, 32);
  assert.equal(output.decodedAudio!.channelData[0]!.length, 32);
  assert.deepEqual(output.decodedAudio!.channelData[0], output.decodedAudio!.channelData[1]);
  assert.ok(first.decodedAudio!.channelData[0]!.every(value => value === 0.25));
});

it("accounts for aligned startup history in both precisions", async () => {
  for (const [precision, bytes] of [["float", 4], ["double", 8]] as const) {
    // order=4 starts at offset 15 and also writes the duplicate at offset 19.
    const scratch = (4 * 4 + 20 + 3 * 4) * bytes;
    const retained = 64 * bytes + 96;
    const limited = new MediaBudgetTracker({ maxMemoryBytes: scratch - 1 });
    await assert.rejects(recursiveLeastSquaresAudio(track(), track(), `arls=order=4:precision=${precision}`, limited),
      { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, 0);
    const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + retained });
    await recursiveLeastSquaresAudio(track(), track(), `arls=order=4:precision=${precision}`, budget);
    assert.equal(budget.getStats().peakMemoryBytes, scratch + retained);
    assert.equal(budget.getStats().currentMemoryBytes, retained);
  }
});

for (const limits of [{ maxSamplesPerTrack: 63 }, { maxDurationSeconds: 0.001 }]) {
  it(`checks ${Object.keys(limits)[0]} before allocation`, async () => {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(recursiveLeastSquaresAudio(track(), track(), "arls", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  });
}

for (const order of [1, 64]) {
  it(`charges work and cooperates with cancellation at order=${order}`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop arls");
    let checks = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => { if (++checks === (order === 1 ? 3 : 4)) timer = setImmediate(() => controller.abort(reason)); };
    try {
      await assert.rejects(recursiveLeastSquaresAudio(track(8192), track(8192), `arls=order=${order}`,
        budget, controller.signal), error => error === reason);
      assert.ok(checks >= (order === 1 ? 3 : 4));
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    } finally { clearImmediate(timer); }
  });
}

it("checks CPU during a single large covariance update and releases failed output", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("arls CPU budget");
  let checks = 0;
  // Initialization takes 16 checkpoints; fail inside the matrix-vector product.
  budget.checkCpu = () => { if (++checks === 19) throw reason; };
  await assert.rejects(recursiveLeastSquaresAudio(track(1), track(1), "arls=order=256", budget), error => error === reason);
  assert.equal(checks, 19);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
