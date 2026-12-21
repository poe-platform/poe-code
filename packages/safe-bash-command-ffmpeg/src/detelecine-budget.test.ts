import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { detelecine } from "./detelecine.js";

function frame(value = 73, width = 4, height = 4) {
  const data = new Uint8Array(width * height * 4).fill(value);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels: new Uint8Array(width * height).fill(value), rgba: data, width, height, format: 8, colorspace: 5, fullRange: 1 } };
}

it("reuses unchanged pixels and charges only retained outputs", async () => {
  const frames = [frame(10), frame(20), frame(30), frame(40)];
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 448 });
  const { frames: output } = await detelecine(frames, "", "gray", 0.25, budget);
  assert.equal(output.length, 3);
  assert.equal(budget.getStats().currentMemoryBytes, 448);
  assert.equal(budget.getStats().peakMemoryBytes, 448);
  assert.equal(output[0]!.data, frames[0]!.data);
  assert.equal(output[0]!.native, frames[0]!.native);
  assert.equal(output[1]!.data, frames[1]!.data);
  assert.equal(output[2]!.native, undefined);
  assert.deepEqual(output[2]!.data.subarray(0, 16), new Uint8Array(16).fill(40));
  assert.deepEqual(output[2]!.data.subarray(16, 32), new Uint8Array(16).fill(30));
  assert.deepEqual(frames[2]!.data, new Uint8Array(64).fill(30));
  assert.equal(output[0]!.ptsSeconds, 1.5625);
  assert.equal(output[2]!.ptsSeconds, 2.1875);
});

it("bounds frames, pixels and retained memory and releases failed output", async () => {
  for (const [limits, limitName] of [
    [{ maxMemoryBytes: 127 }, "maxMemoryBytes"],
    [{ maxMemoryBytes: 448 }, "maxMemoryBytes"],
    [{ maxFrames: 1 }, "maxFrames"],
    [{ maxPixelsPerFrame: 15 }, "maxPixelsPerFrame"]
  ] as const) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(1);
    await assert.rejects(detelecine([frame(), frame(), frame(), frame()], "", "gray", 0.25, budget), { limitName });
    assert.equal(budget.getStats().currentMemoryBytes, 1);
  }
});

it("checks CPU and cancellation during wide-row copies", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop detelecine");
    let weavingChecks = 0;
    budget.checkCpu = () => {
      if (budget.getStats().currentMemoryBytes > 256 && ++weavingChecks === 2) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    const input = frame(73, 65536, 4);
    await assert.rejects(detelecine([input, input, input, input], "", "gray", 0.25, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unsupported formats, rates and changing dimensions", async () => {
  for (const [frames, format, duration] of [
    [[frame(), frame(73, 3)], "gray", 0.25], [[frame()], "yuv420p", 0.25], [[frame()], "gray", 0]
  ] as const) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(detelecine([...frames], "", format, duration, budget), /detelecine:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("handles empty and already cancelled clips", async () => {
  assert.deepEqual((await detelecine([], "", "gray", 0.25, new MediaBudgetTracker())).frames, []);
  const reason = new Error("cancelled");
  await assert.rejects(detelecine([frame()], "", "gray", 0.25, new MediaBudgetTracker(), AbortSignal.abort(reason)), error => error === reason);
});
