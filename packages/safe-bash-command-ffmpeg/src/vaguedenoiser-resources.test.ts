import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { vaguedenoiser } from "./vaguedenoiser.js";

function frame(width = 48, height = 48, gray = true) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * (gray ? 1 : 3) }, (_, i) => (i * 37 + 21) % 256);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: gray ? 8 : 5, fullRange: 0, colorspace: 5 } };
}

it("reuses admitted scratch and retains each output's native pixels, RGBA and metadata", async () => {
  const source = frame(), budget = new MediaBudgetTracker();
  const original = source.native.pixels.slice();
  const outputs = await vaguedenoiser([source, source, source], "8:soft:2:50:1:universal", budget);
  for (const output of outputs) {
    assert.equal(output.ptsSeconds, source.ptsSeconds);
    assert.equal(output.durationSeconds, source.durationSeconds);
    assert.equal(output.native!.colorspace, source.native.colorspace);
    assert.equal(output.native!.fullRange, source.native.fullRange);
    assert.equal(output.native!.rgba, output.data);
  }
  assert.deepEqual(source.native.pixels, original);
  assert.deepEqual(source.data, new Uint8Array(source.data.length));
  assert.equal(budget.getStats().currentMemoryBytes, 48 * 48 * 5 * 3);
  assert.equal(budget.getStats().peakMemoryBytes, 48 * 48 * 5 * 3 + (48 * 48 + 48) * 4);
});

it("rejects scratch or retained-frame overcommit and preserves prior reservations", async () => {
  const scratch = (48 * 48 + 48) * 4, retained = 48 * 48 * 5;
  for (const limit of [scratch - 1, scratch + retained - 1, scratch + 2 * retained - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 100 + limit });
    budget.allocateMemory(100);
    await assert.rejects(vaguedenoiser([frame(), frame()], "", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("checks CPU during transform work and releases failed outputs and scratch", async () => {
  const budget = new MediaBudgetTracker(), reason = new Error("CPU exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 40) throw reason; };
  await assert.rejects(vaguedenoiser([frame()], "", budget), error => error === reason);
  assert.equal(checks, 40);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("honors cancellation during processing and when every plane is disabled", async () => {
  for (const options of ["", "planes=0"]) {
    const controller = new AbortController(), budget = new MediaBudgetTracker(), reason = new Error("stop wavelet");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === (options ? 2 : 40)) controller.abort(reason); };
    await assert.rejects(vaguedenoiser([frame(), frame()], options, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("does not release existing memory on cancellation before admission", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  controller.abort();
  await assert.rejects(vaguedenoiser([frame()], "", budget, controller.signal), /abort/i);
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});

it("disables all planes without allocating scratch or output", async () => {
  const source = frame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  const output = await vaguedenoiser([source], "planes=0", budget);
  assert.equal(output[0], source);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("processes selected YUV444P planes independently and copies unselected planes", async () => {
  const source = frame(48, 48, false), size = 48 * 48;
  const filtered = (await vaguedenoiser([source], "threshold=8:method=soft:planes=7", new MediaBudgetTracker()))[0]!;
  for (const mask of [1, 2, 4]) {
    const output = (await vaguedenoiser([source], `threshold=8:method=soft:planes=${mask}`, new MediaBudgetTracker()))[0]!;
    for (let plane = 0; plane < 3; plane++) {
      const expected = mask & (1 << plane) ? filtered : source;
      assert.deepEqual(output.native!.pixels.subarray(plane * size, (plane + 1) * size),
        expected.native!.pixels.subarray(plane * size, (plane + 1) * size));
    }
  }
});

it("keeps odd-sized and small constant pictures stable with a zero threshold", async () => {
  for (const [width, height] of [[1, 1], [3, 5], [17, 19], [49, 51]]) {
    const source = frame(width, height);
    source.native.pixels.fill(103);
    const output = (await vaguedenoiser([source], "threshold=0:nsteps=32", new MediaBudgetTracker()))[0]!;
    assert.deepEqual(output.native!.pixels, source.native.pixels);
  }
});

it("rejects missing or stale native pictures and changed dimensions without leaking reservations", async () => {
  const source = frame();
  for (const frames of [
    [{ ...source, native: { ...source.native, format: 5 } }],
    [{ ...source, data: source.data.slice() }],
    [source, frame(64, 48)]
  ]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(vaguedenoiser(frames, "", budget), /vaguedenoiser:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
