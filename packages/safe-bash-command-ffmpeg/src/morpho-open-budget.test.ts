import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { morpho } from "./morpho.js";

function frame(width = 16, height = 16, value = 100) {
  const pixels = new Uint8Array(width * height * 3).fill(value);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
}

it("bounds opening scratch and retained frames before allocation", async () => {
  const main = frame(), structure = frame(3, 3, 255);
  const scratch = 72 + 256, retained = 256 * 7;
  for (const maximum of [scratch - 1, scratch + retained - 1, scratch + 2 * retained - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum + 200 });
    budget.allocateMemory(200);
    await assert.rejects(morpho([main, main], [structure], "mode=open:structure=first", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + 2 * retained });
  const output = await morpho([main, main], [structure], "mode=open:structure=first", budget);
  assert.equal(budget.getStats().peakMemoryBytes, scratch + 2 * retained);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * retained);
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
});

it("opens selected planes using the same offsets twice, preserving empty and disabled planes", async () => {
  const main = frame(3, 1), structure = frame(3, 1, 0);
  main.native.pixels.set([30, 20, 10, 60, 50, 40, 90, 80, 70]);
  structure.native.pixels.set([128, 127, 0, 0, 0, 255, 0, 0, 0]);
  const [output] = await morpho([main], [structure], "mode=open:planes=5", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [0, 255, 30, 60, 50, 40, 90, 80, 70]);
  assert.deepEqual([...main.native.pixels], [30, 20, 10, 60, 50, 40, 90, 80, 70]);
});

it("meters the second opening pass and releases memory on CPU failure", async () => {
  const budget = new MediaBudgetTracker(), reason = new Error("second pass exhausted");
  budget.allocateMemory(200);
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw reason; };
  await assert.rejects(morpho([frame(32, 32)], [frame(3, 1, 255)], "mode=open:planes=1", budget), error => error === reason);
  assert.equal(checks, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 200);
});

it("observes cancellation during the second opening pass", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const reason = new Error("stop opening");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(morpho([frame(32, 32)], [frame(3, 1, 255)], "mode=open:planes=1", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
