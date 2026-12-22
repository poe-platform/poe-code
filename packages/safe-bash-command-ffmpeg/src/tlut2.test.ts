import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { tlut2 } from "./tlut2.js";

function frame(value: number, width = 4, height = 2, format = 79) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height * (format === 79 ? 4 : format === 5 ? 3 : 1)).fill(value);
  return { width, height, data, ptsSeconds: value / 4, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 5, fullRange: 0 } };
}

it("primes once, reads original history and preserves current timing and untouched planes", async () => {
  const input = [frame(10), frame(30), frame(15), frame(90)];
  const output = await tlut2(input, "c0=y:c1=abs(x-y):c3=0", new MediaBudgetTracker());
  assert.equal(output.length, 3);
  for (const [index, result] of output.entries()) {
    const previous = input[index]!, current = input[index + 1]!;
    assert.deepEqual([...result.native!.pixels], [
      ...Array(8).fill(previous.native.pixels[0]),
      ...Array(8).fill(Math.abs(current.native.pixels[0]! - previous.native.pixels[0]!)),
      ...Array(8).fill(current.native.pixels[0]), ...Array(8).fill(0)
    ]);
    assert.equal(result.ptsSeconds, current.ptsSeconds);
    assert.equal(result.durationSeconds, current.durationSeconds);
    assert.equal(result.native!.rgba, result.data);
    assert.deepEqual(result.data, scaleVideoPicture(result, result.width, result.height));
  }
  for (const original of input) assert.ok(original.native.pixels.every(value => value === original.ptsSeconds * 4));
  assert.deepEqual(await tlut2([input[0]!], "", new MediaBudgetTracker()), []);
});

for (const format of [8, 5, 79]) it(`evaluates component expressions and clips samples (${format})`, async () => {
  const input = [frame(10, 4, 2, format), frame(30, 4, 2, format)];
  for (const [expression, value] of [["x", 30], ["y", 10], ["x-y", 20], ["-10", 0], ["300", 255], ["x/4", 7], ["w+h+bdx+bdy", 22]] as const) {
    const [output] = await tlut2(input, `c0=${expression}`, new MediaBudgetTracker());
    assert.ok(output!.native!.pixels.subarray(0, 8).every(sample => sample === value));
  }
});

it("bounds output and conversion scratch allocations and releases them on failure", async () => {
  const input = [frame(10, 128, 128), frame(30, 128, 128)];
  const budget = new MediaBudgetTracker();
  await tlut2(input, "c1=abs(x-y)", budget);
  const { peakMemoryBytes, currentMemoryBytes } = budget.getStats();
  assert.equal(currentMemoryBytes, 128 * 128 * 8);
  assert.ok(peakMemoryBytes > currentMemoryBytes);
  for (const maxMemoryBytes of [0, currentMemoryBytes - 1, peakMemoryBytes - 1]) {
    const limited = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(tlut2(input, "c1=abs(x-y)", limited), { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }]) {
    const limited = new MediaBudgetTracker(limits);
    await assert.rejects(tlut2(input, "", limited), { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU and cancellation during samples and conversion, releasing owned memory", async () => {
  const input = [frame(10, 128, 128), frame(30, 128, 128)];
  for (const stop of [1, 8, 20, 74, 77]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop tlut2");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === stop) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(tlut2(input, "c1=abs(x-y)", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("yields to timer cancellation during a frame", async () => {
  const input = [frame(10, 128, 128), frame(30, 128, 128)];
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("cancel tlut2");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(tlut2(input, "c1=abs(x-y)", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearTimeout(timer); }
});

it("rejects invalid options and incompatible retained planes", async () => {
  const input = frame(10);
  for (const options of ["c4=x", "c0=", "c0=unknown", "c0=abs("]) {
    await assert.rejects(tlut2([input, input], options, new MediaBudgetTracker()), /tlut2:/);
  }
  for (const other of [frame(10, 2, 4), frame(10, 4, 2, 5),
    { ...input, native: { ...input.native, pixels: new Uint8Array(1) } },
    { ...input, data: input.data.slice() }]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(tlut2([input, other], "", budget), /tlut2:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
