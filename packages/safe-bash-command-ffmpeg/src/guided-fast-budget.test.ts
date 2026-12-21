import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { guided } from "./guided.js";

function frame() {
  const width = 32, height = 32;
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, fullRange: 0, colorspace: 5 } };
}

it("sizes scratch to the decimated grid and retains only output storage", async () => {
  const source = frame();
  for (const sub of [2, 4]) {
    const outputBytes = 32 * 32 * 7;
    const scratchBytes = (32 / sub) ** 2 * 6 * Float32Array.BYTES_PER_ELEMENT;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 200 + outputBytes * 2 + scratchBytes });
    budget.allocateMemory(200);
    const outputs = await guided([source, source], undefined, `radius=4:mode=fast:sub=${sub}`, budget);
    assert.equal(budget.getStats().peakMemoryBytes, 200 + outputBytes * 2 + scratchBytes);
    assert.equal(budget.getStats().currentMemoryBytes, 200 + outputBytes * 2);
    for (const output of outputs) {
      assert.equal(output.native!.rgba, output.data);
      assert.deepEqual(output.native!.pixels.subarray(32 * 32), source.native.pixels.subarray(32 * 32));
    }
  }
});

it("releases failed scratch and output reservations without releasing caller memory", async () => {
  const source = frame();
  const scratchBytes = 16 * 16 * 6 * Float32Array.BYTES_PER_ELEMENT;
  const outputBytes = 32 * 32 * 7;
  for (const maxMemoryBytes of [200, 200 + scratchBytes, 200 + scratchBytes + outputBytes]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(200);
    await assert.rejects(guided([source, source], undefined, "radius=4:mode=fast:sub=2", budget),
      { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("checks sample work inside fast-mode moment and coefficient passes", async () => {
  for (const stop of [4, 8, 10]) {
    const budget = new MediaBudgetTracker(), reason = new Error("sample work exhausted");
    budget.allocateMemory(200);
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(guided([frame()], undefined, "radius=4:mode=fast:sub=2", budget),
      error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("yields for cancellation during fast-mode filtering and releases its memory", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const reason = new Error("stop guided");
  let checks = 0;
  budget.checkCpu = () => {
    if (++checks === 5) setImmediate(() => controller.abort(reason));
  };
  await assert.rejects(guided([frame()], undefined, "radius=4:mode=fast:sub=2", budget, controller.signal),
    error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
