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

it("charges all three planes and resets field parity at odd-height plane boundaries", async () => {
  const frames = [10, 20, 30, 40].map(value => {
    const input = frame(value, 2, 3);
    input.native.format = 5;
    input.native.pixels = Uint8Array.from({ length: 18 }, (_, at) => value + at);
    return input;
  });
  const bytes = 3 * 128 + 6 * 7;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
  const { frames: output } = await detelecine(frames, "", "yuv444p", 0.25, budget);
  assert.equal(budget.getStats().currentMemoryBytes, bytes);
  assert.equal(output[0]!.native, frames[0]!.native);
  assert.equal(output[2]!.native!.rgba, output[2]!.data);
  for (let plane = 0; plane < 3; plane++) for (let row = 0; row < 3; row++) {
    const offset = plane * 6 + row * 2;
    assert.deepEqual(output[2]!.native!.pixels.subarray(offset, offset + 2),
      frames[row % 2 === 0 ? 3 : 2]!.native.pixels.subarray(offset, offset + 2));
  }
  const limited = new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 });
  await assert.rejects(detelecine(frames, "", "yuv444p", 0.25, limited), { limitName: "maxMemoryBytes" });
  assert.equal(limited.getStats().currentMemoryBytes, 0);
});

it("checks CPU and cancellation while weaving each native plane", async () => {
  for (const plane of [0, 1, 2]) for (const cancel of [false, true]) {
    const input = frame(73, 65536, 2);
    input.native.format = 5;
    input.native.pixels = new Uint8Array(input.width * input.height * 3);
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop native plane");
    let checks = 0;
    budget.checkCpu = () => {
      // Eight RGBA chunks precede the two chunks in each native plane.
      if (budget.getStats().currentMemoryBytes > 256 && ++checks === 9 + plane * 2) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(detelecine([input, input, input, input], "", "yuv444p", 0.25, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
