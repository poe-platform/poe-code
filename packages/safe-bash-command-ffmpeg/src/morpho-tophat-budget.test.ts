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

it("bounds top-hat scratch and retained frames before allocation", async () => {
  const main = frame(), structure = frame(3, 3, 255);
  const scratch = 72 + 256, retained = 256 * 7;
  for (const maximum of [scratch - 1, scratch + retained - 1, scratch + 2 * retained - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum + 200 });
    budget.allocateMemory(200);
    await assert.rejects(morpho([main, main], [structure], "mode=tophat:structure=first", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + 2 * retained });
  const output = await morpho([main, main], [structure], "mode=tophat:structure=first", budget);
  assert.equal(budget.getStats().peakMemoryBytes, scratch + 2 * retained);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * retained);
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
});

it("subtracts opening from selected planes, preserving empty and disabled planes", async () => {
  const main = frame(3, 1), structure = frame(3, 1, 0);
  main.native.pixels.set([10, 90, 20, 60, 50, 40, 90, 80, 70]);
  structure.native.pixels.set([255, 255, 255, 255, 255, 255, 0, 0, 0]);
  const [output] = await morpho([main], [structure], "mode=tophat:planes=5", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [0, 70, 0, 60, 50, 40, 90, 80, 70]);
  assert.deepEqual([...main.native.pixels], [10, 90, 20, 60, 50, 40, 90, 80, 70]);
});

it("meters the second top-hat pass and releases memory on CPU failure", async () => {
  const budget = new MediaBudgetTracker(), reason = new Error("second pass exhausted");
  budget.allocateMemory(200);
  let checks = 0;
  // The fourth check occurs after 4096 mask/neighbor visits, in the dilation pass.
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  await assert.rejects(morpho([frame(32, 32)], [frame(3, 1, 255)], "mode=tophat:planes=1", budget), error => error === reason);
  assert.equal(checks, 4);
  assert.equal(budget.getStats().currentMemoryBytes, 200);
});

it("observes cancellation during the second top-hat pass", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const reason = new Error("stop top-hat");
  let checks = 0;
  // Schedule abort after the input copy; the next yield is in the dilation pass.
  budget.checkCpu = () => { if (++checks === 3) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(morpho([frame(32, 32)], [frame(3, 1, 255)], "mode=tophat:planes=1", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
