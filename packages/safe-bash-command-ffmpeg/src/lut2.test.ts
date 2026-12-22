import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { lut2 } from "./lut2.js";

function frame(value: number, ptsSeconds = 0, width = 4, height = 2, format = 79) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height * (format === 79 ? 4 : format === 5 ? 3 : 1)).fill(value);
  return { width, height, data, ptsSeconds, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 5, fullRange: 0 } };
}

it("selects reference timestamps, repeats either final input and preserves main duration", async () => {
  const main = [0, 1, 2, 3].map(index => frame(10, index / 4));
  const reference = [0, 1, 2, 3].map(index => frame(index * 20, index / 3));
  for (const [mode, expected] of [["", [0, 0, 20, 40, 60]], [":ts_sync_mode=0", [0, 0, 20, 40, 60]],
    [":ts_sync_mode=nearest", [0, 20, 20, 40, 60]], [":ts_sync_mode=1", [0, 20, 20, 40, 60]]] as const) {
    const output = await lut2(main, reference, `c0=y${mode}`, new MediaBudgetTracker());
    assert.deepEqual(output.map(result => result.native!.pixels[0]), expected);
    assert.deepEqual(output.map(result => result.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
    assert.ok(output.every(result => result.durationSeconds === 0.25));
  }
  const repeated = await lut2(main, [reference[0]!], "c0=y", new MediaBudgetTracker());
  assert.equal(repeated.length, main.length);
  assert.ok(repeated.every(result => result.native!.pixels[0] === 0));
  assert.ok(main.every(input => input.native.pixels.every(value => value === 10)));
  assert.deepEqual(await lut2([], reference, "", new MediaBudgetTracker()), []);
});

it("retains the earlier reference at a nearest midpoint and skips before reference start", async () => {
  const reference = [frame(20, 0.25), frame(80, 0.75)];
  const output = await lut2([frame(10, 0), frame(10, 0.5)], reference, "c0=y:ts_sync_mode=nearest", new MediaBudgetTracker());
  assert.deepEqual(output.map(result => [result.ptsSeconds, result.native!.pixels[0]]), [[0.5, 20], [0.75, 80]]);
});

for (const format of [8, 5, 79]) it(`evaluates independent component expressions and clips samples (${format})`, async () => {
  const main = frame(30, 0, 4, 2, format), reference = frame(10, 0, 4, 2, format);
  for (const [expression, value] of [["x", 30], ["y", 10], ["x-y", 20], ["-10", 0], ["300", 255], ["x/4", 7], ["w+h+bdx+bdy", 22]] as const) {
    const [output] = await lut2([main], [reference], `c0=${expression}:c1=abs(x-y):c3=0`, new MediaBudgetTracker());
    assert.ok(output!.native!.pixels.subarray(0, 8).every(sample => sample === value));
    if (format !== 8) {
      assert.deepEqual([...output!.native!.pixels.subarray(8)], [
        ...Array(8).fill(20), ...Array(8).fill(30), ...(format === 79 ? Array(8).fill(0) : [])
      ]);
    }
    assert.equal(output!.native!.rgba, output!.data);
    assert.deepEqual(output!.data, scaleVideoPicture(output!, 4, 2));
  }
});

it("bounds retained output and conversion scratch, releasing only owned memory on failure", async () => {
  const main = [frame(30, 0, 128, 128)], reference = [frame(10, 0, 128, 128)];
  const budget = new MediaBudgetTracker();
  await lut2(main, reference, "c1=abs(x-y)", budget);
  const { peakMemoryBytes, currentMemoryBytes } = budget.getStats();
  assert.equal(currentMemoryBytes, 128 * 128 * 8 + 136);
  assert.ok(peakMemoryBytes > currentMemoryBytes);
  for (const maxMemoryBytes of [0, currentMemoryBytes - 1, peakMemoryBytes - 1]) {
    const limited = new MediaBudgetTracker({ maxMemoryBytes: maxMemoryBytes + 17 });
    limited.allocateMemory(17);
    await assert.rejects(lut2(main, reference, "c1=abs(x-y)", limited), { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, 17);
  }
  for (const limits of [{ maxFrames: 1 }, { maxPixelsPerFrame: 1 }]) {
    const limited = new MediaBudgetTracker(limits);
    await assert.rejects(lut2([...main, ...main], reference, "", limited), { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU and cancellation during samples and conversion, releasing owned memory", async () => {
  const main = [frame(30, 0, 128, 128)], reference = [frame(10, 0, 128, 128)];
  for (const stop of [1, 8, 20, 74, 77]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop lut2");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === stop) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(lut2(main, reference, "c1=abs(x-y)", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("yields to timer cancellation during a frame", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("cancel lut2");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(lut2([frame(30, 0, 128, 128)], [frame(10, 0, 128, 128)], "c1=abs(x-y)", budget,
      controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearTimeout(timer); }
});

it("rejects invalid expressions, sync modes and incompatible retained planes", async () => {
  const input = frame(10);
  for (const options of ["c4=x", "c0=", "c0=unknown", "c0=abs(", "ts_sync_mode=unknown", "ts_sync_mode=2"]) {
    await assert.rejects(lut2([input], [input], options, new MediaBudgetTracker()), /lut2:/);
  }
  await assert.rejects(lut2([input], [], "", new MediaBudgetTracker()), /reference frame/);
  for (const other of [frame(10, 0, 2, 4), frame(10, 0, 4, 2, 5),
    { ...input, native: { ...input.native, pixels: new Uint8Array(1) } },
    { ...input, data: input.data.slice() }]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(lut2([input], [other], "", budget), /lut2:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
