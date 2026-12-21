import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { repeatfields } from "./repeatfields.js";

function frame(value = 73, width = 4, height = 4) {
  const data = new Uint8Array(width * height * 4).fill(value);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels: new Uint8Array(width * height).fill(value), rgba: data, width, height, format: 8, colorspace: 5, fullRange: 1 } };
}

it("reuses the first picture and charges only retained outputs", async () => {
  const first = frame(10), second = frame(20), third = frame(30);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 512 });
  const output = await repeatfields([first, second, third], "", "gray", budget);
  assert.equal(output[0], first);
  assert.equal(budget.getStats().currentMemoryBytes, 512);
  assert.equal(budget.getStats().peakMemoryBytes, 512);
  for (const [index, result] of output.entries()) {
    assert.equal(result.ptsSeconds, first.ptsSeconds);
    assert.equal(result.durationSeconds, first.durationSeconds);
    if (index) assert.equal(result.native, undefined);
  }
  assert.deepEqual(output[2]!.data.subarray(0, 16), new Uint8Array(16).fill(20));
  assert.deepEqual(output[2]!.data.subarray(16, 32), new Uint8Array(16).fill(30));
  assert.deepEqual(second.data, new Uint8Array(64).fill(20));
});

it("bounds frames, pixels and retained memory and releases failed output", async () => {
  for (const [limits, limitName] of [
    [{ maxMemoryBytes: 127 }, "maxMemoryBytes"],
    [{ maxMemoryBytes: 319 }, "maxMemoryBytes"],
    [{ maxFrames: 1 }, "maxFrames"],
    [{ maxPixelsPerFrame: 15 }, "maxPixelsPerFrame"]
  ] as const) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(1);
    await assert.rejects(repeatfields([frame(), frame()], "", "gray", budget), { limitName });
    assert.equal(budget.getStats().currentMemoryBytes, 1);
  }
});

it("checks CPU and cancellation during wide-row copies", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop repeatfields");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 6) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    const input = frame(73, 65536, 4);
    await assert.rejects(repeatfields([input, input], "", "gray", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unsupported formats and changing dimensions", async () => {
  for (const [frames, format] of [[[frame(), frame(73, 3)], "gray"], [[frame()], "yuv420p"]] as const) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(repeatfields([...frames], "", format, budget), /repeatfields:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("handles empty and already cancelled clips", async () => {
  assert.deepEqual(await repeatfields([], "", "gray", new MediaBudgetTracker()), []);
  const reason = new Error("cancelled");
  await assert.rejects(repeatfields([frame()], "", "gray", new MediaBudgetTracker(), AbortSignal.abort(reason)), error => error === reason);
});
