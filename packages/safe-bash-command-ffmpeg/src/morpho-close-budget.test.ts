import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { morpho } from "./morpho.js";

function frame(width = 16, height = 16, value = 100, format = 5) {
  const pixels = new Uint8Array(width * height * (format === 8 ? 1 : 3)).fill(value);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 5, fullRange: 0 } };
}

it("reserves one intermediate plane and all retained close frames before allocation", async () => {
  const main = frame(), structure = frame(3, 3, 255);
  const scratch = 72 + 256, retained = 16 * 16 * 7;
  for (const maximum of [scratch - 1, scratch + retained - 1, scratch + 2 * retained - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum + 200 });
    budget.allocateMemory(200);
    await assert.rejects(morpho([main, main], [structure], "mode=close:structure=first", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + 2 * retained });
  const output = await morpho([main, main], [structure], "mode=close:structure=first", budget);
  assert.equal(budget.getStats().peakMemoryBytes, scratch + 2 * retained);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * retained);
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  for (const result of output) {
    assert.equal(result.native!.rgba, result.data);
    assert.equal(result.ptsSeconds, main.ptsSeconds);
    assert.equal(result.durationSeconds, main.durationSeconds);
    assert.deepEqual(result.native!.pixels, main.native.pixels);
  }
});

it("meters the second close pass and releases retained frames on CPU failure", async () => {
  const budget = new MediaBudgetTracker(), reason = new Error("second pass exhausted");
  budget.allocateMemory(200);
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 6) throw reason; };
  await assert.rejects(morpho([frame(64, 64)], [frame(1, 1, 255)], "mode=close:planes=1", budget), error => error === reason);
  assert.equal(checks, 6);
  assert.equal(budget.getStats().currentMemoryBytes, 200);
});

it("yields to cancellation between the maximum and minimum passes", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const reason = new Error("stop close");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 5) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(morpho([frame(64, 64)], [frame(1, 1, 255)], "mode=close:planes=1", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("uses the same asymmetric structure for both passes and preserves disabled and empty planes", async () => {
  const main = frame(3, 1), structure = frame(3, 1, 0);
  main.native.pixels.set([10, 20, 30, 40, 50, 60, 70, 80, 90]);
  structure.native.pixels.set([128, 127, 0, 0, 0, 255, 0, 0, 0]);
  const [output] = await morpho([main], [structure], "mode=close:planes=5", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [255, 0, 10, 40, 50, 60, 70, 80, 90]);
  assert.deepEqual([...main.native.pixels], [10, 20, 30, 40, 50, 60, 70, 80, 90]);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  assert.equal((await morpho([main], [structure], "mode=close:planes=8", budget))[0], main);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("closes native grayscale without changing its metadata", async () => {
  const main = frame(3, 1, 0, 8), structure = frame(3, 1, 255, 8);
  main.native.pixels.set([30, 10, 20]);
  const [output] = await morpho([main], [structure], "mode=close", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [30, 20, 20]);
  assert.equal(output!.native!.fullRange, main.native.fullRange);
});
