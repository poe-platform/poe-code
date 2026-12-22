import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { filterScheduledTempo } from "./audio-tempo-commands.js";

// Recorded public PCM16 outputs for 250 ms of (1337*i % 8192)-4096, atempo=1.25.
const references = [
  [8000, 1608, "8c4b70f0a99779894eb03a07d11c9349551eb3d788083df849b8d32b64ec72bc"],
  [16000, 3271, "497ceddcd84985c43ba32e8cc0a6951e51b30dbb4adea68ae3c1f4bc99de0519"],
  [32000, 6413, "23e1ac1fb0058ea35d526e99ce9466f4f7e47e4524bb60d5f25b2d8e8f6e83b1"],
  [48000, 9549, "b13fb84ff917f7a08bbfd5ce331cdc1d5da21997c0f781fc86a798d335f71d44"]
] as const;

it("keeps atempo alignment and tail PCM with subquadratic correlation work", async () => {
  const checks: number[] = [];
  for (const [rate, count, hash] of references) {
    const samples = Float32Array.from({ length: rate / 4 }, (_, i) => (1337 * i % 8192 - 4096) / 32768);
    const frames = Array.from({ length: Math.ceil(samples.length / 1024) }, (_, i) => ({
      start: i * 1024, end: Math.min(samples.length, (i + 1) * 1024), pts: i * 1024
    }));
    const budget = new MediaBudgetTracker();
    let calls = 0;
    const checkCpu = budget.checkCpu.bind(budget);
    budget.checkCpu = () => { calls++; checkCpu(); };
    const result = await filterScheduledTempo([samples], rate, "s16", 1.25, [], frames, budget);
    const output = result.channels[0]!;
    const pcm = Buffer.alloc(output.length * 2);
    for (let i = 0; i < output.length; i++) pcm.writeInt16LE(Math.round(output[i]! * 32768), i * 2);
    assert.equal(output.length, count);
    assert.equal(createHash("sha256").update(pcm).digest("hex"), hash);
    checks.push(calls);
  }
  // Checkpoints bound fixed chunks of arithmetic, independent of machine speed.
  assert.ok(checks[2]! < checks[0]! * 7, `8/16/32/48 kHz work checkpoints: ${checks}`);
  assert.ok(checks[3]! < 200, `48 kHz work checkpoints: ${checks[3]}`);
});

for (const [rate, length, count] of [[8000, 2017, 2273], [11025, 2773, 3285]] as const) {
  it(`preserves direct correlation alignment for sparse stereo at ${rate} Hz`, async () => {
    const channels = [new Float32Array(length), new Float32Array(length)];
    for (const [frame, channel] of [[5, 0], [24, 1], [1022, 0], [1023, 1]] as const) channels[channel]![frame] = 0.125;
    const frames = Array.from({ length: Math.ceil(length / 512) }, (_, i) => ({
      start: i * 512, end: Math.min(length, (i + 1) * 512), pts: i * 512
    }));
    const result = await filterScheduledTempo(channels, rate, "s16", 0.75, [], frames, new MediaBudgetTracker());
    // Direct-correlation references: zero-score lags retain the earliest match.
    const expected = [new Float32Array(count), new Float32Array(count)];
    for (const [frame, left, right] of [
      [5, 4095, 0], [24, 0, 4092], [958, 620, 0], [959, 0, 602],
      [1022, 4095, 0], [1023, 0, 4095], [1086, 566, 0], [1087, 0, 584]
    ] as const) {
      expected[0]![frame] = left / 32768;
      expected[1]![frame] = right / 32768;
    }
    for (let c = 0; c < 2; c++) {
      assert.equal(result.channels[c]!.length, count);
      assert.deepEqual([...result.channels[c]!.entries()].filter(([, value]) => value !== 0),
        [...expected[c]!.entries()].filter(([, value]) => value !== 0));
    }
  });
}

it("accounts for one reusable correlation workspace and avoids it for short clips", async () => {
  for (const length of [32, 12000]) {
    const budget = new MediaBudgetTracker();
    const allocations: number[] = [], releases: number[] = [];
    const allocate = budget.allocateMemory.bind(budget), release = budget.releaseMemory.bind(budget);
    budget.allocateMemory = bytes => { allocations.push(bytes); allocate(bytes); };
    budget.releaseMemory = bytes => { releases.push(bytes); release(bytes); };
    await filterScheduledTempo([new Float32Array(length)], 48000, "s16", 1.25, [],
      [{ start: 0, end: length, pts: 0 }], budget);
    const scratchBytes = 2048 * 2 * 4 * 8;
    assert.equal(allocations.filter(bytes => bytes === scratchBytes).length, length === 32 ? 0 : 1);
    assert.deepEqual(releases, length === 32 ? [] : [scratchBytes]);
  }
});

it("enforces the memory limit before allocating FFT scratch", async () => {
  const samples = new Float32Array(12000);
  await assert.rejects(filterScheduledTempo([samples], 48000, "s16", 1.25, [],
    [{ start: 0, end: samples.length, pts: 0 }], new MediaBudgetTracker({ maxMemoryBytes: 100000 })), /maxMemoryBytes/);
});

for (const failure of ["abort", "cpu"] as const) {
  it(`stops during correlation on ${failure} and releases scratch`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("correlation stopped");
    const allocate = budget.allocateMemory.bind(budget), release = budget.releaseMemory.bind(budget);
    let allocated = false, released = false;
    budget.allocateMemory = bytes => {
      allocate(bytes);
      if (bytes === 2048 * 2 * 4 * 8) {
        allocated = true;
        if (failure === "abort") queueMicrotask(() => controller.abort(reason));
      }
    };
    budget.releaseMemory = bytes => { released = true; release(bytes); };
    budget.checkCpu = () => { if (failure === "cpu" && allocated) throw reason; };
    const samples = new Float32Array(12000);
    await assert.rejects(filterScheduledTempo([samples], 48000, "s16", 1.25, [],
      [{ start: 0, end: samples.length, pts: 0 }], budget, controller.signal), error => error === reason);
    assert.equal(allocated, true);
    assert.equal(released, true);
  });
}
