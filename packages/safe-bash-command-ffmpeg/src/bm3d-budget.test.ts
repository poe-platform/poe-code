import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { bm3d } from "./bm3d.js";

function frame(width = 48, height = 48) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height * 3).fill(100);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, fullRange: 0, colorspace: 5 } };
}

it("preserves timing, color metadata and inputs while retaining admitted output", async () => {
  const source = frame(), budget = new MediaBudgetTracker();
  const outputs = await bm3d([source, source], "block=8:group=4", budget);
  for (const output of outputs) {
    assert.equal(output.ptsSeconds, source.ptsSeconds);
    assert.equal(output.durationSeconds, source.durationSeconds);
    assert.equal(output.native!.colorspace, source.native.colorspace);
    assert.equal(output.native!.fullRange, source.native.fullRange);
    assert.equal(output.native!.rgba, output.data);
    assert.deepEqual(output.native!.pixels, source.native.pixels);
  }
  assert.deepEqual(source.data, new Uint8Array(48 * 48 * 4));
  assert.deepEqual(source.native.pixels, new Uint8Array(48 * 48 * 3).fill(100));
  assert.equal(budget.getStats().currentMemoryBytes, 2 * 48 * 48 * 7);
  assert.ok(budget.getStats().peakMemoryBytes > budget.getStats().currentMemoryBytes);
});

it("bypasses inactive planes without scratch or output allocation", async () => {
  const source = frame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  const outputs = await bm3d([source], "planes=8", budget);
  assert.equal(outputs[0], source);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("admits scratch and every retained frame before allocation and releases failed reservations", async () => {
  const source = frame(), measured = new MediaBudgetTracker();
  await bm3d([source], "block=8:group=4", measured);
  for (const maxMemoryBytes of [201, 200 + measured.getStats().peakMemoryBytes]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(200);
    await assert.rejects(bm3d([source, source], "block=8:group=4", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("checks processing budgets during transforms and block searches", async () => {
  for (const argument of ["block=8:group=1", "block=8:group=4:range=2147483647", "block=64:group=256"]) {
    const budget = new MediaBudgetTracker(), reason = new Error("CPU exhausted");
    budget.allocateMemory(200);
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 12) throw reason; };
    await assert.rejects(bm3d([frame(64, 64)], argument, budget), error => error === reason);
    assert.equal(checks, 12);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("yields for cancellation during processing and between inactive frames", async () => {
  for (const argument of ["block=8:group=4:range=2147483647", "planes=0"]) {
    const controller = new AbortController(), budget = new MediaBudgetTracker(), reason = new Error("stop bm3d");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === (argument === "planes=0" ? 2 : 10)) setImmediate(() => controller.abort(reason));
    };
    await assert.rejects(bm3d([frame(), frame(), frame()], argument, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("preserves existing memory reservations when already cancelled", async () => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(200);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(bm3d([frame()], "", budget, controller.signal), /abort/i);
  assert.equal(budget.getStats().currentMemoryBytes, 200);
});

it("rejects unsupported or stale native pixels and mismatched or undersized frames", async () => {
  const source = frame();
  for (const inputs of [
    [{ ...source, native: { ...source.native, format: 8 } }],
    [{ ...source, data: source.data.slice() }], [source, frame(64, 48)], [frame(4, 4)]
  ]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(bm3d(inputs, "", budget), /bm3d:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
