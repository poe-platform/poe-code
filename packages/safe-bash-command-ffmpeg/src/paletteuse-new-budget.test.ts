import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { paletteuse } from "./paletteuse.js";

function frame(width = 16, height = 16, value = 255) {
  return { width, height, data: new Uint8Array(width * height * 4).fill(value),
    ptsSeconds: 0, durationSeconds: 1, keyframe: true };
}

it("reserves bounded palette scratch and every retained output before allocation", async () => {
  const input = frame(), palette = frame();
  const budget = new MediaBudgetTracker();
  const output = await paletteuse([input, input], [palette], "dither=none", budget);
  const { peakMemoryBytes, currentMemoryBytes } = budget.getStats();
  assert.equal(currentMemoryBytes, input.data.length * 2);
  assert.ok(peakMemoryBytes < currentMemoryBytes + 8192);
  assert.notEqual(output[0]!.data, output[1]!.data);
  assert.deepEqual(output[0], input);
  for (const maximum of [peakMemoryBytes - 1, peakMemoryBytes - input.data.length - 1, 1]) {
    const limited = new MediaBudgetTracker({ maxMemoryBytes: maximum + 200 });
    limited.allocateMemory(200);
    await assert.rejects(paletteuse([input, input], [palette], "dither=none", limited), /maxMemoryBytes/);
    assert.equal(limited.getStats().currentMemoryBytes, 200);
  }
});

it("meters color comparisons and releases output on CPU exhaustion", async () => {
  const budget = new MediaBudgetTracker(), reason = new Error("color search exhausted");
  let checks = 0;
  budget.allocateMemory(200);
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  await assert.rejects(paletteuse([frame(64, 64)], [frame()], "dither=none", budget), error => error === reason);
  assert.equal(checks, 4);
  assert.equal(budget.getStats().currentMemoryBytes, 200);
});

it("yields for cancellation during color searches", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop paletteuse");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(paletteuse([frame(64, 64)], [frame()], "dither=none", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects palettes other than 256 colors and unsupported options", async () => {
  for (const [palette, options] of [[frame(15, 16), "dither=none"], [frame(), "dither=unknown"], [frame(), "dither=none:new=2"]] as const) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(paletteuse([frame()], [palette], options, budget), /paletteuse:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("uses perceptual lightness and removes stale native pixels", async () => {
  const input = frame(1, 1, 100), palette = frame(16, 16, 0);
  input.data[3] = 255;
  for (let offset = 3; offset < palette.data.length; offset += 4) palette.data[offset] = 255;
  palette.data.set([255, 255, 255, 255], 4);
  const native = { pixels: input.data, rgba: input.data, width: 1, height: 1, format: 26, colorspace: 5, fullRange: 1 };
  const [output] = await paletteuse([{ ...input, native }], [palette], "dither=none", new MediaBudgetTracker());
  // Neutral Oklab places 100 closer to white; Euclidean RGB would choose black.
  assert.deepEqual([...output!.data], [255, 255, 255, 255]);
  assert.equal(output!.native, undefined);
  assert.deepEqual([...input.data], [100, 100, 100, 255]);
});

it("updates palettes by timestamp, refreshes transparency, and repeats the last palette", async () => {
  const first = frame(), second = { ...frame(16, 16, 64), ptsSeconds: 2 };
  first.data.set([0, 255, 0, 0], 1020);
  for (let offset = 3; offset < second.data.length; offset += 4) second.data[offset] = 255;
  second.data.set([255, 0, 0, 0], 1020);
  const main = [0, 1, 2, 3].map(ptsSeconds => {
    const input = { ...frame(2, 1), ptsSeconds };
    input.data[3] = 127;
    return input;
  });
  const output = await paletteuse(main, [first, second], "dither=none:new=1", new MediaBudgetTracker());
  assert.deepEqual(output.map(result => [...result.data]), [
    [0, 255, 0, 0, 255, 255, 255, 255], [0, 255, 0, 0, 255, 255, 255, 255],
    [255, 0, 0, 0, 64, 64, 64, 255], [255, 0, 0, 0, 64, 64, 64, 255]
  ]);
  assert.deepEqual(output.map(result => result.ptsSeconds), [0, 1, 2, 3]);
});
