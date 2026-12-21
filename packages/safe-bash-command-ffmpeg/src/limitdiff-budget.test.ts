import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { limitdiff } from "./limitdiff.js";

function frame(width = 128, height = 128, format = 5, value = 100) {
  const pixels = new Uint8Array(width * height * (format === 5 ? 3 : 1)).fill(value);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 0, fullRange: 1 } };
}

it("truncates signed elastic increments toward zero and includes threshold boundaries", async () => {
  const filtered = frame(8, 1, 8), source = frame(8, 1, 8);
  filtered.native.pixels.set([75, 74, 51, 50, 125, 126, 149, 150]);
  const [output] = await limitdiff([filtered], [source], "0.1:2:0:1", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [75, 76, 99, 100, 125, 124, 101, 100]);
  assert.equal(output!.ptsSeconds, filtered.ptsSeconds);
  assert.equal(output!.durationSeconds, filtered.durationSeconds);
  assert.deepEqual([...filtered.native.pixels], [75, 74, 51, 50, 125, 126, 149, 150]);
});

for (const format of [5, 8]) it(`accounts for retained pixels and bounded conversion scratch (${format})`, async () => {
  const input = frame(128, 128, format);
  const retained = input.data.length + input.native.pixels.length;
  const scratch = format === 5 ? 4096 * 14 + 128 : 0;
  const peak = 2 * retained + scratch;
  await assert.rejects(limitdiff([input], [input], "", new MediaBudgetTracker({ maxMemoryBytes: retained - 1 })),
    { limitName: "maxMemoryBytes" });
  await assert.rejects(limitdiff([input, input], [input, input], "", new MediaBudgetTracker({ maxMemoryBytes: peak - 1 })),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
  const output = await limitdiff([input, input], [input, input], "", budget);
  assert.equal(budget.getStats().peakMemoryBytes, peak);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * retained);
  assert.equal(budget.getStats().decodedFrames, 2);
  for (const result of output) {
    assert.deepEqual(result.native!.pixels, input.native.pixels);
    assert.notEqual(result.native!.pixels, input.native.pixels);
    assert.equal(result.native!.rgba, result.data);
  }
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
});

it("enforces frame and pixel limits before allocating output", async () => {
  const input = frame();
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(limitdiff([input], [input], "", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

for (const planes of [0, 7]) it(`checks CPU and yields for cancellation within a frame (planes=${planes})`, async () => {
  const input = frame();
  for (const abort of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController(), reason = new Error("stop limitdiff");
    let checks = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    budget.checkCpu = () => {
      if (++checks !== 3) return;
      if (abort) timer = setTimeout(() => controller.abort(reason), 0);
      else throw reason;
    };
    try {
      await assert.rejects(limitdiff([input], [input], `planes=${planes}`, budget, controller.signal), error => error === reason);
      assert.ok(checks >= 3);
      assert.equal(budget.getStats().currentMemoryBytes, input.data.length + input.native.pixels.length);
    } finally { clearTimeout(timer); }
  }
});

it("rejects unsupported options and mismatched inputs", async () => {
  const input = frame(4, 4);
  for (const option of ["threshold=", "threshold=-0.1", "threshold=1.1", "elasticity=NaN", "elasticity=11",
    "planes=1.5", "planes=16", "reference=1", "unknown=1"]) {
    await assert.rejects(limitdiff([input], [input], option, new MediaBudgetTracker()), /limitdiff:/);
  }
  for (const other of [frame(2, 8), frame(4, 4, 8), { ...input, ptsSeconds: 2 },
    { ...input, durationSeconds: 1 }, { ...input, native: { ...input.native, rgba: new Uint8Array(64) } },
    { ...input, native: { ...input.native, pixels: new Uint8Array(1) } }]) {
    await assert.rejects(limitdiff([input], [other], "", new MediaBudgetTracker()), /limitdiff:/);
  }
  await assert.rejects(limitdiff([input], [], "", new MediaBudgetTracker()), /matching frame counts/);
});

it("preserves every filtered plane when no planes are selected", async () => {
  const filtered = frame(4, 4, 5, 200), source = frame(4, 4, 5, 100);
  const [output] = await limitdiff([filtered], [source], "planes=0", new MediaBudgetTracker());
  assert.deepEqual(output!.native!.pixels, filtered.native.pixels);
});

it("releases bounded YUV scratch when CPU limits interrupt conversion", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker(), reason = new Error("stop conversion");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 15) throw reason; };
  await assert.rejects(limitdiff([input], [input], "", budget), error => error === reason);
  const retained = input.data.length + input.native.pixels.length;
  assert.equal(budget.getStats().peakMemoryBytes, retained + 4096 * 14 + 128);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
});
