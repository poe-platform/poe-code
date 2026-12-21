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

for (const elasticity of [1, 2]) it(`uses reference only for gating at both threshold edges (elasticity=${elasticity})`, async () => {
  const filtered = frame(8, 1, 8), source = frame(8, 1, 8), reference = frame(8, 1, 8);
  source.native.pixels.set([40, 40, 40, 40, 180, 180, 180, 180]);
  reference.native.pixels.set([75, 74, 51, 50, 125, 126, 149, 150]);
  const [output] = await limitdiff([filtered], [source], `0.1:${elasticity}:1:1`, new MediaBudgetTracker(), undefined, [reference]);
  assert.deepEqual([...output!.native!.pixels], elasticity === 1 ? [100, 40, 40, 40, 100, 180, 180, 180] :
    [100, 97, 42, 40, 100, 104, 177, 180]);
  assert.equal(output!.ptsSeconds, filtered.ptsSeconds);
  assert.equal(output!.durationSeconds, filtered.durationSeconds);
  assert.deepEqual([...reference.native.pixels], [75, 74, 51, 50, 125, 126, 149, 150]);
});

for (const format of [5, 8]) it(`reserves independent retained frames and releases conversion scratch with a reference (${format})`, async () => {
  const input = frame(128, 128, format), reference = frame(128, 128, format, 200);
  const retained = input.data.length + input.native.pixels.length;
  const scratch = format === 5 ? 4096 * 14 + 128 : 0;
  const peak = 2 * retained + scratch;
  await assert.rejects(limitdiff([input], [input], "reference=1", new MediaBudgetTracker({ maxMemoryBytes: retained - 1 }), undefined, [reference]),
    { limitName: "maxMemoryBytes" });
  await assert.rejects(limitdiff([input, input], [input, input], "reference=1", new MediaBudgetTracker({ maxMemoryBytes: peak - 1 }), undefined, [reference, reference]),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
  const output = await limitdiff([input, input], [input, input], "reference=1", budget, undefined, [reference, reference]);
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

it("enforces frame and pixel limits before allocating reference-gated output", async () => {
  const input = frame();
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(limitdiff([input], [input], "reference=1", budget, undefined, [input]), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

for (const planes of [0, 7]) it(`checks CPU and yields during reference-gated pixels (planes=${planes})`, async () => {
  const input = frame(), reference = frame(128, 128, 5, 200);
  for (const abort of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController(), reason = new Error("stop reference gating");
    let checks = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    budget.checkCpu = () => {
      if (++checks !== 3) return;
      if (abort) timer = setTimeout(() => controller.abort(reason), 0);
      else throw reason;
    };
    try {
      await assert.rejects(limitdiff([input], [input], `reference=1:planes=${planes}`, budget, controller.signal, [reference]), error => error === reason);
      assert.ok(checks >= 3);
      assert.equal(budget.getStats().currentMemoryBytes, input.data.length + input.native.pixels.length);
    } finally { clearTimeout(timer); }
  }
});

it("requires the third input exactly when reference=1 and validates its frames", async () => {
  const input = frame(4, 4);
  await assert.rejects(limitdiff([input], [input], "reference=1", new MediaBudgetTracker()), /requires three inputs/);
  await assert.rejects(limitdiff([input], [input], "", new MediaBudgetTracker(), undefined, [input]), /requires two inputs/);
  await assert.rejects(limitdiff([input], [input], "reference=1", new MediaBudgetTracker(), undefined, []), /matching frame counts/);
  for (const reference of [frame(2, 8), frame(4, 4, 8), { ...input, ptsSeconds: 2 },
    { ...input, durationSeconds: 1 }, { ...input, native: { ...input.native, rgba: new Uint8Array(64) } },
    { ...input, native: { ...input.native, pixels: new Uint8Array(1) } }]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(limitdiff([input], [input], "reference=1", budget, undefined, [reference]), /limitdiff:/);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});
