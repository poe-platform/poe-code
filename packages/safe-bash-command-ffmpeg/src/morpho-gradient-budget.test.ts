import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { morpho } from "./morpho.js";

function frame(width = 8, height = 8, value = 100) {
  const pixels = new Uint8Array(width * height * 3).fill(value);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
}

it("subtracts extrema of selected neighbors and preserves disabled or empty planes", async () => {
  const main = frame(3, 1), structure = frame(3, 1, 0);
  main.native.pixels.set([10, 20, 30, 40, 50, 60, 70, 80, 90]);
  structure.native.pixels.set([128, 255, 127, 0, 0, 255, 0, 0, 0]);
  const [output] = await morpho([main], [structure], "mode=gradient:planes=5", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [0, 10, 10, 40, 50, 60, 70, 80, 90]);
  assert.deepEqual([...main.native.pixels], [10, 20, 30, 40, 50, 60, 70, 80, 90]);
});

it("bounds gradient scratch and retained frames before allocation", async () => {
  const main = frame(), structure = frame(3, 3, 255);
  for (const maximum of [71, 72 + 447, 72 + 895]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum + 200 });
    budget.allocateMemory(200);
    await assert.rejects(morpho([main, main], [structure], "mode=gradient:structure=first", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 72 + 896 });
  const output = await morpho([main, main], [structure], "mode=gradient:structure=first", budget);
  assert.equal(budget.getStats().peakMemoryBytes, 72 + 896);
  assert.equal(budget.getStats().currentMemoryBytes, 896);
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
});

it("meters gradient neighborhood work and releases memory on CPU failure", async () => {
  const budget = new MediaBudgetTracker(), reason = new Error("sample work exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 8) throw reason; };
  await assert.rejects(morpho([frame()], [frame(33, 33, 255)], "mode=gradient", budget), error => error === reason);
  assert.equal(checks, 8);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("yields to cancellation while computing gradient over a large neighborhood", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const reason = new Error("stop gradient");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(morpho([frame()], [frame(33, 33, 255)], "mode=gradient", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
