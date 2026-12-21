import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { guided } from "./guided.js";

function frame(width = 32, height = 32, value = 100) {
  const pixels = new Uint8Array(width * height * 3).fill(value);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
}

for (const [mode, sub] of [["basic", 1], ["fast", 2], ["fast", 4]] as const) {
  it(`bounds scratch and releases it between frames in ${mode}/${sub}`, async () => {
    const source = frame(31, 29), reference = frame(31, 29, 50), size = 31 * 29;
    const scratch = Math.ceil(31 / sub) * Math.ceil(29 / sub) * 24;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + 14 * size });
    const output = await guided([source, source], [reference, reference],
      `guidance=on:mode=${mode}:sub=${Math.max(2, sub)}`, budget);
    assert.equal(budget.getStats().peakMemoryBytes, scratch + 14 * size);
    assert.equal(budget.getStats().currentMemoryBytes, 14 * size);
    for (const result of output) {
      assert.equal(result.ptsSeconds, source.ptsSeconds);
      assert.equal(result.durationSeconds, source.durationSeconds);
      assert.equal(result.native!.rgba, result.data);
      assert.equal(result.native!.colorspace, source.native.colorspace);
      assert.equal(result.native!.fullRange, source.native.fullRange);
      assert.deepEqual(result.native!.pixels.subarray(size), source.native.pixels.subarray(size));
      assert.notEqual(result.native!.pixels, source.native.pixels);
    }
    assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
    assert.deepEqual(source.native.pixels, new Uint8Array(size * 3).fill(100));
    assert.deepEqual(reference.native.pixels, new Uint8Array(size * 3).fill(50));
  });
}

it("reserves scratch and retained output before allocating and preserves existing reservations on failure", async () => {
  const source = frame(), size = 32 * 32;
  for (const maximum of [24 * size - 1, 31 * size - 1, 38 * size - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum + 200 });
    budget.allocateMemory(200);
    await assert.rejects(guided([source, source], [source, source], "guidance=on", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("charges neighborhood sample work even on small images with large radii", async () => {
  const source = frame(8, 8);
  for (const stop of [3, 100, 120]) {
    const budget = new MediaBudgetTracker(), reason = new Error("sample work exhausted");
    budget.allocateMemory(200);
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(guided([source], [source], "guidance=on:radius=20", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("yields for cancellation during a neighborhood and between inactive frames", async () => {
  for (const planes of [1, 0]) {
    const source = frame(), controller = new AbortController(), budget = new MediaBudgetTracker();
    const reason = new Error("stop guided");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 2) setImmediate(() => controller.abort(reason)); };
    await assert.rejects(guided([source, source, source], [source, source, source],
      `guidance=on:planes=${planes}`, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bypasses inactive planes without allocation", async () => {
  const source = frame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  assert.equal((await guided([source], [source], "guidance=on:planes=8", budget))[0], source);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("rejects mismatched geometry, timing, frame counts, and stale or unsupported native pixels", async () => {
  const source = frame();
  for (const references of [[], [frame(16, 64)], [{ ...source, ptsSeconds: 2 }],
    [{ ...source, durationSeconds: 1 }], [{ ...source, data: source.data.slice() }],
    [{ ...source, native: { ...source.native, format: 8 } }],
    [{ ...source, native: { ...source.native, pixels: source.native.pixels.subarray(1) } }]]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(guided([source], references, "guidance=on", budget), /guided:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
