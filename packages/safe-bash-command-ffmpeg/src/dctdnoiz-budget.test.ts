import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { dctdnoiz } from "./dctdnoiz.js";

function frame(width = 32, height = 32) {
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i * 37 % 256);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true };
}

it("preserves alpha, unprocessed borders, input bytes and frame timing", async () => {
  const source = frame(35, 33), original = source.data.slice();
  const [output] = await dctdnoiz([source], "n=3:overlap=0:sigma=20", new MediaBudgetTracker());
  assert.equal(output!.ptsSeconds, source.ptsSeconds);
  assert.equal(output!.durationSeconds, source.durationSeconds);
  assert.equal(output!.keyframe, source.keyframe);
  for (let y = 0; y < source.height; y++) for (let x = 0; x < source.width; x++) {
    const i = (y * source.width + x) * 4;
    assert.equal(output!.data[i + 3], original[i + 3]);
    if (x >= 32 || y >= 32) assert.deepEqual(output!.data.subarray(i, i + 4), original.subarray(i, i + 4));
  }
  assert.deepEqual(source.data, original);
});

it("reuses admitted scratch across frames and retains only output memory", async () => {
  const source = frame(), budget = new MediaBudgetTracker();
  const output = await dctdnoiz([source, source, source], "n=4:overlap=8:sigma=20", budget);
  assert.equal(output.length, 3);
  assert.deepEqual(output[0]!.data, output[2]!.data);
  assert.notEqual(output[0]!.data, output[2]!.data);
  assert.equal(budget.getStats().currentMemoryBytes, 3 * source.data.length);
  assert.equal(budget.getStats().peakMemoryBytes, 3 * source.data.length + 6 * 32 * 32 * 4 + 2 * 16 * 16 * 4);
});

it("reserves scratch and every output before allocation, releasing failures", async () => {
  const source = frame(), scratch = 6 * 32 * 32 * 4 + 2 * 16 * 16 * 4;
  for (const maxMemoryBytes of [scratch - 1, scratch + source.data.length - 1, scratch + 2 * source.data.length - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maxMemoryBytes + 100 });
    budget.allocateMemory(100);
    await assert.rejects(dctdnoiz([source, source], "n=4:overlap=8:sigma=20", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("checks CPU during preparation, block transforms and output conversion", async () => {
  for (const stop of [8, 100, 300]) {
    const budget = new MediaBudgetTracker(), reason = new Error("CPU exhausted");
    budget.allocateMemory(100);
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(dctdnoiz([frame()], "n=3:overlap=4:sigma=20", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("yields to cancellation during overlapping block transforms", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker(), reason = new Error("stop DCT");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 80) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(dctdnoiz([frame()], "sigma=20", budget, controller.signal), error => error === reason);
  assert.ok(checks >= 80 && checks < 100);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("keeps existing reservations when already cancelled", async () => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  await assert.rejects(dctdnoiz([frame()], "", budget, AbortSignal.abort()));
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});

it("rejects undersized, mismatched and truncated frames without leaking reservations", async () => {
  for (const frames of [[frame(4, 4)], [frame(), frame(48, 32)], [{ ...frame(), data: new Uint8Array(1) }]]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(dctdnoiz(frames, "", budget), /dctdnoiz:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
