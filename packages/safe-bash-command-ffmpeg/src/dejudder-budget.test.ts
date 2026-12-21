import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { dejudder } from "./dejudder.js";

function frame(ptsSeconds: number) {
  const data = new Uint8Array(64).fill(73), pixels = new Uint8Array(16).fill(73);
  return { width: 4, height: 4, data, ptsSeconds, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width: 4, height: 4, format: 8, colorspace: 5, fullRange: 1 } };
}

it("retains pixel buffers and charges only new frame metadata", async () => {
  const input = [frame(0), frame(0.25)];
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 256 });
  const output = await dejudder(input, "cycle=4", "gray", 4, budget);
  assert.equal(output.timescale, 32);
  for (const [index, result] of output.frames.entries()) {
    assert.equal(result.data, input[index]!.data);
    assert.equal(result.native, input[index]!.native);
    assert.equal(result.ptsSeconds, input[index]!.ptsSeconds);
    assert.equal(result.durationSeconds, 0.03125);
    assert.equal(input[index]!.durationSeconds, 0.25);
  }
  assert.equal(budget.getStats().currentMemoryBytes, 256);
  assert.equal(budget.getStats().peakMemoryBytes, 256);
});

it("bounds retained frames, pixel dimensions and memory, releasing failed output", async () => {
  for (const [limits, limitName] of [[{ maxMemoryBytes: 255 }, "maxMemoryBytes"],
    [{ maxFrames: 1 }, "maxFrames"], [{ maxPixelsPerFrame: 15 }, "maxPixelsPerFrame"]] as const) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(dejudder([frame(0), frame(0.25)], "4", "gray", 4, budget), { limitName });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("yields for cancellation and checks CPU work while retaining frames", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop dejudder");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 2) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    const frames = Array.from({ length: 1025 }, (_, index) => frame(index / 4));
    await assert.rejects(dejudder(frames, "4", "gray", 4, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unsupported formats and irregular or nonfinite timestamps", async () => {
  for (const [frames, format] of [[[frame(0)], "rgb24"], [[frame(0), frame(0.25), frame(0.75)], "gray"],
    [[frame(NaN)], "gray"], [[frame(0), frame(0)], "gray"]] as const) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(dejudder([...frames], "4", format, 4, budget), /dejudder:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
