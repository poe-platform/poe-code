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

it("bounds scratch and retained output, releasing only scratch on success", async () => {
  const main = frame(), structure = frame(3, 3, 255);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 72 + 2 * 16 * 16 * 7 });
  const output = await morpho([main, main], [structure], "structure=first", budget);
  assert.equal(budget.getStats().peakMemoryBytes, 72 + 2 * 16 * 16 * 7);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * 16 * 16 * 7);
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  for (const result of output) {
    assert.equal(result.native!.rgba, result.data);
    assert.equal(result.ptsSeconds, main.ptsSeconds);
    assert.equal(result.durationSeconds, main.durationSeconds);
    assert.deepEqual(result.native!.pixels, main.native.pixels);
  }
});

it("reserves before allocation and releases failed reservations without affecting input memory", async () => {
  for (const maximum of [71, 72 + 1791, 72 + 3583]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum + 200 });
    budget.allocateMemory(200);
    await assert.rejects(morpho([frame(), frame()], [frame(3, 3, 255)], "structure=first", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("meters neighborhood samples and releases retained frames on CPU failure", async () => {
  const main = frame(8, 8), structure = frame(33, 33, 255);
  const budget = new MediaBudgetTracker(), reason = new Error("sample work exhausted");
  budget.allocateMemory(200);
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 8) throw reason; };
  await assert.rejects(morpho([main], [structure], "", budget), error => error === reason);
  assert.equal(checks, 8);
  assert.equal(budget.getStats().currentMemoryBytes, 200);
});

it("yields to cancellation during a large neighborhood", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const reason = new Error("stop morpho");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(morpho([frame(8, 8)], [frame(33, 33, 255)], "", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("preserves disabled and empty planes, thresholds at 128, and ignores out-of-bounds neighbors", async () => {
  const main = frame(3, 1), structure = frame(3, 1, 0);
  main.native.pixels.set([30, 20, 10, 60, 50, 40, 90, 80, 70]);
  structure.native.pixels.set([128, 127, 0, 0, 0, 255, 0, 0, 0]);
  const [output] = await morpho([main], [structure], "planes=5", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [255, 30, 20, 60, 50, 40, 90, 80, 70]);
  assert.deepEqual([...main.native.pixels], [30, 20, 10, 60, 50, 40, 90, 80, 70]);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  assert.equal((await morpho([main], [structure], "planes=8", budget))[0], main);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("also erodes native grayscale without changing frame metadata", async () => {
  const main = frame(3, 1, 0, 8), structure = frame(3, 1, 255, 8);
  main.native.pixels.set([30, 20, 10]);
  const [output] = await morpho([main], [structure], "", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [20, 10, 10]);
  assert.equal(output!.native!.fullRange, main.native.fullRange);
});

it("rejects unsupported frames and mismatched timing before retaining output", async () => {
  const main = frame(), structure = frame(3, 3, 255);
  for (const reference of [[], [{ ...structure, ptsSeconds: 1 }], [{ ...structure, durationSeconds: 1 }],
    [{ ...structure, data: structure.data.slice() }], [frame(3, 3, 255, 8)],
    [{ ...structure, native: { ...structure.native, pixels: new Uint8Array(1) } }]]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(morpho([main], reference, "", budget), /morpho:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
