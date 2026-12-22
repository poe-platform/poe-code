import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { morpho } from "./morpho.js";

function frames(count: number, width = 16, height = 16) {
  return Array.from({ length: count }, (_, index) => {
    const pixels = new Uint8Array(width * height * 3).fill(255);
    const data = new Uint8Array(width * height * 4);
    return { width, height, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
      native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
  });
}

it("stops at either input EOF, including an empty input", async () => {
  for (const option of ["shortest=1", "eof_action=endall"]) {
    for (const [mainCount, structureCount] of [[4, 2], [2, 4], [0, 2], [2, 0]] as const) {
      const main = frames(mainCount), structure = frames(structureCount, 3, 3);
      const output = await morpho(main, structure, option, new MediaBudgetTracker());
      assert.equal(output.length, Math.min(mainCount, structureCount));
      for (const [index, frame] of output.entries()) {
        assert.equal(frame.ptsSeconds, index / 4);
        assert.deepEqual(frame.native!.pixels, main[index]!.native.pixels);
      }
    }
  }
});

it("bounds scratch and retained frames and releases reservations on failure", async () => {
  const main = frames(4), structure = frames(2, 3, 3);
  const scratch = 72, retained = 16 * 16 * 7;
  for (const maximum of [scratch - 1, scratch + retained - 1, scratch + 2 * retained - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum + 200 });
    budget.allocateMemory(200);
    await assert.rejects(morpho(main, structure, "shortest=1", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: scratch + 2 * retained });
  assert.equal((await morpho(main, structure, "shortest=1", budget)).length, 2);
  assert.equal(budget.getStats().peakMemoryBytes, scratch + 2 * retained);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * retained);
});

it("charges filtered frames to the pixel budget", async () => {
  for (const limits of [{ maxPixelsPerFrame: 255 }, { maxFrames: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(morpho(frames(4), frames(2, 3, 3), "eof_action=endall", budget), /maxPixelsPerFrame|maxFrames/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("honors cancellation during filtering and releases retained memory", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker();
  const reason = new Error("stop morphology");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 5) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(morpho(frames(4, 64, 64), frames(2, 3, 3), "shortest=1", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects unsupported termination values", async () => {
  const main = frames(4), structure = frames(2, 3, 3);
  for (const option of ["shortest=2", "eof_action=2", "eof_action=pass"]) {
    await assert.rejects(morpho(main, structure, option, new MediaBudgetTracker()), /morpho:/);
  }
});
