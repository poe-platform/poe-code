import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { morpho } from "./morpho.js";

function frame(index: number, width = 16, height = 16, value = 100) {
  const pixels = new Uint8Array(width * height * 3).fill(value);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
}

it("retains separately computed main frames after secondary EOF within the same memory budget", async () => {
  const main = Array.from({ length: 4 }, (_, index) => frame(index, 16, 16, index * 10));
  const reference = [frame(0, 3, 3, 255), frame(1, 3, 3, 255)];
  const retained = 4 * 16 * 16 * 7;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 72 + retained });
  const output = await morpho(main, reference, "eof_action=repeat", budget);
  assert.equal(output.length, 4);
  assert.equal(budget.getStats().peakMemoryBytes, 72 + retained);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
  for (const [index, result] of output.entries()) {
    assert.equal(result.ptsSeconds, main[index]!.ptsSeconds);
    assert.equal(result.durationSeconds, main[index]!.durationSeconds);
    assert.deepEqual(result.native!.pixels, main[index]!.native.pixels);
    assert.notEqual(result.native!.pixels, main[index]!.native.pixels);
    if (index) assert.notEqual(result.native!.pixels, output[index - 1]!.native!.pixels);
  }
});

it("releases retained output when the repeated tail exceeds memory or frame limits", async () => {
  for (const limits of [{ maxMemoryBytes: 200 + 72 + 3 * 16 * 16 * 7 - 1 }, { maxFrames: 2 }]) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(200);
    await assert.rejects(morpho([frame(0), frame(1), frame(2)], [frame(0, 3, 3, 255)],
      "eof_action=repeat", budget), /maxMemoryBytes|maxFrames/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("honors cancellation and CPU checks while recomputing a repeated structure", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop after secondary EOF");
    let frames = 0;
    const recordFrame = budget.recordFrame.bind(budget);
    budget.recordFrame = (width, height) => { frames++; recordFrame(width, height); };
    budget.checkCpu = () => {
      if (frames === 2) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    budget.allocateMemory(200);
    await assert.rejects(morpho([frame(0, 64, 64), frame(1, 64, 64)], [frame(0, 3, 3, 255)],
      "eof_action=repeat", budget, controller.signal), error => error === reason);
    assert.equal(frames, 2);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});
