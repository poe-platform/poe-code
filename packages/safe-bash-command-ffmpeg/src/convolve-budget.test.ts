import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { convolve } from "./convolve.js";

function frame(width = 8, height = 8, point = false) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height * 3);
  if (point) {
    for (let plane = 0; plane < 3; plane++) pixels[plane * width * height + height / 2 * width + width / 2] = 128;
  } else {
    for (let i = 0; i < pixels.length; i++) pixels[i] = i % 251;
  }
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, rgba: data, pixels, format: 5, colorspace: 5, fullRange: 0 } };
}

it("adds shifted noise, truncates and clips only selected planes, retaining metadata and exact input", async () => {
  const source = frame(), impulse = frame(8, 8, true);
  // Nonzero impulses normalize to unit mass regardless of their intensity.
  impulse.native.pixels[36] = 1;
  source.native.pixels[0] = 251;
  const before = source.native.pixels.slice();
  const [output] = await convolve([[source], [impulse]], "1:all:0.25", new MediaBudgetTracker());
  const expected = before.slice();
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    expected[y * 8 + x] = Math.min(255, Math.trunc(before[y * 8 + x]! + before[((y + 4) % 8) * 8 + (x + 4) % 8]! / 4));
  }
  assert.equal(expected[0], 255);
  assert.deepEqual(output!.native!.pixels, expected);
  assert.deepEqual(output!.data, scaleVideoPicture(output!, 8, 8));
  assert.equal(output!.native!.rgba, output!.data);
  assert.equal(output!.ptsSeconds, source.ptsSeconds);
  assert.equal(output!.durationSeconds, source.durationSeconds);
  assert.equal(output!.keyframe, source.keyframe);
  assert.deepEqual(source.native.pixels, before);
});

it("uses the first impulse across frames and passes disabled planes through without scratch", async () => {
  const source = frame(), impulse = frame(8, 8, true);
  const result = await convolve([[source, source], [impulse]], "impulse=first:noise=0", new MediaBudgetTracker());
  for (const output of result) assert.deepEqual(output.native!.pixels, source.native.pixels);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  assert.equal((await convolve([[source], [frame()]], "planes=0", budget))[0], source);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("reserves live outputs and converter scratch before allocation and releases rejected reservations", async () => {
  const source = frame(), impulse = frame(8, 8, true);
  const bytes = 64 * 7, scratch = 64 * 14 + 128;
  for (const maxMemoryBytes of [bytes - 1, bytes + scratch - 1, 2 * bytes + scratch - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    // Include caller-owned live memory to ensure cleanup cannot release inputs.
    budget.allocateMemory(17);
    await assert.rejects(convolve([[source, source], [impulse, impulse]], "noise=0", budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 17);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2 * bytes + scratch });
  await convolve([[source, source], [impulse, impulse]], "noise=0", budget);
  assert.equal(budget.getStats().peakMemoryBytes, 2 * bytes + scratch);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * bytes);
});

it("meters impulse scanning, sample transforms and conversion, releasing all storage on failure", async () => {
  const source = frame(128, 128), impulse = frame(128, 128, true);
  // Each stage must check work, including the final bounded converter chunk.
  for (const stop of [3, 7, 26, 27, 33]) {
    const budget = new MediaBudgetTracker(), reason = new Error("work exhausted");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(convolve([[source], [impulse]], "noise=0", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("yields for cancellation during transformation and keeps the original reason", async () => {
  const source = frame(128, 128), impulse = frame(128, 128, true);
  const controller = new AbortController(), reason = new Error("stop convolution");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { if (++checks === 7) timer = setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(convolve([[source], [impulse]], "noise=0", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearImmediate(timer); }
});

it("rejects invalid options and incompatible inputs without leaking retained frames", async () => {
  for (const argument of ["planes=-1", "planes=16", "planes=1.5", "noise=NaN", "noise=2", "noise=", "impulse=2", "unknown=1"]) {
    await assert.rejects(convolve([[frame()], [frame(8, 8, true)]], argument, new MediaBudgetTracker()), /convolve:/);
  }
  for (const change of [{ width: 6 }, { ptsSeconds: 4 }, { durationSeconds: 1 },
    { native: { ...frame().native, format: 0 } }, { native: { ...frame().native, pixels: new Uint8Array(191) } }]) {
    const budget = new MediaBudgetTracker();
    const bad = { ...frame(8, 8, true), ...change };
    await assert.rejects(convolve([[frame(), frame()], [frame(8, 8, true), bad]], "", budget), /convolve:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  for (const impulse of [frame(), { ...frame(), native: { ...frame().native, pixels: new Uint8Array(192) } }]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(convolve([[frame()], [impulse]], "", budget), /convolve:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  await assert.rejects(convolve([[frame()], []], "", new MediaBudgetTracker()), /two video inputs/);
  await assert.rejects(convolve([[frame(), frame()], [frame(8, 8, true)]], "", new MediaBudgetTracker()), /matching frame counts/);
});
