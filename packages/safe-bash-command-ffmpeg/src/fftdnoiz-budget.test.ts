import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { fftdnoiz } from "./fftdnoiz.js";

function frame(format = 8, width = 48, height = 48) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height * (format === 8 ? 1 : format === 0 ? 1.5 : 3)).fill(100);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 5, fullRange: 1 } };
}

it("reuses admitted FFT scratch and charges retained pixels and RGBA for every frame", async () => {
  const source = frame(), budget = new MediaBudgetTracker();
  const output = await fftdnoiz([source, source, source], "block=16", budget);
  for (const value of output) {
    assert.equal(value.ptsSeconds, source.ptsSeconds);
    assert.equal(value.durationSeconds, source.durationSeconds);
    assert.equal(value.native!.colorspace, 5);
    assert.equal(value.native!.fullRange, 1);
    assert.equal(value.native!.rgba, value.data);
    assert.deepEqual(value.native!.pixels, source.native.pixels);
    assert.notEqual(value.native!.pixels, source.native.pixels);
  }
  assert.deepEqual(source.data, new Uint8Array(source.data.length));
  assert.deepEqual(source.native.pixels, new Uint8Array(source.native.pixels.length).fill(100));
  assert.equal(budget.getStats().currentMemoryBytes, 3 * 48 * 48 * 5);
  assert.equal(budget.getStats().peakMemoryBytes, 3 * 48 * 48 * 5 + (2 * 16 * 16 + 3 * 16) * 4 + 4 * 16 * 8 + 9 * 4);
});

it("admits scratch, retained frames and YUV conversion storage before allocating", async () => {
  const scratch = (2 * 16 * 16 + 3 * 16) * 4 + 4 * 16 * 8 + 9 * 4;
  for (const format of [8, 0, 5]) {
    const source = frame(format), bytes = source.data.length + source.native.pixels.length;
    for (const limit of [scratch - 1, scratch + bytes - 1, scratch + 2 * bytes - 1]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes: limit + 100 });
      budget.allocateMemory(100);
      await assert.rejects(fftdnoiz([source, source], "block=16", budget), /maxMemoryBytes/);
      assert.equal(budget.getStats().currentMemoryBytes, 100);
    }
  }
});

it("meters work inside large FFT blocks and releases failed output and scratch", async () => {
  for (const stop of [4, 8, 16]) {
    const budget = new MediaBudgetTracker(), reason = new Error("CPU exhausted");
    budget.allocateMemory(100);
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(fftdnoiz([frame(8, 256, 256)], "block=256", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("yields to cancellation during FFT processing", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const reason = new Error("stop fftdnoiz");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 8) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(fftdnoiz([frame(8, 256, 256)], "block=256", budget, controller.signal), error => error === reason);
  assert.ok(checks >= 8);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("does not release existing reservations on pre-abort", async () => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  await assert.rejects(fftdnoiz([frame()], "", budget, AbortSignal.abort()));
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});

it("preserves inactive frames and checks cancellation between them", async () => {
  const source = frame(), budget = new MediaBudgetTracker();
  const result = await fftdnoiz([source, source], "planes=0", budget);
  assert.equal(result[0], source);
  assert.equal(result[1], source);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  const controller = new AbortController();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) controller.abort(); };
  await assert.rejects(fftdnoiz([source, source], "planes=0", budget, controller.signal));
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects stale native storage and planes too small for the overlap", async () => {
  const source = frame();
  for (const invalid of [frame(8, 4, 4), frame(2),
    { ...source, data: source.data.slice() },
    { ...source, native: { ...source.native, pixels: new Uint8Array(1) } }]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(fftdnoiz([source, invalid], "block=16", budget), /fftdnoiz:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
