import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { interlace } from "./interlace.js";

function frame(width = 4, height = 4) {
  return { width, height, data: new Uint8Array(width * height * 4),
    ptsSeconds: 1, durationSeconds: 0.25, keyframe: true };
}

it("charges only retained output and leaves source storage untouched", async () => {
  const first = frame(), second = frame();
  first.data.fill(17);
  second.data.fill(29);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2 * (64 + 128) });
  const result = await interlace([first, second, first, second, first], "lowpass=off", "gray", budget);
  assert.equal(result.length, 2);
  assert.equal(result[0]!.ptsSeconds, 1);
  assert.equal(result[0]!.durationSeconds, 0.5);
  assert.deepEqual(first.data, new Uint8Array(64).fill(17));
  assert.deepEqual(second.data, new Uint8Array(64).fill(29));
  assert.notEqual(result[0]!.data, first.data);
  assert.equal(budget.getStats().peakMemoryBytes, 384);
  assert.equal(budget.getStats().currentMemoryBytes, 384);
});

it("bounds retained frames, pixels, and memory before output allocation", async () => {
  for (const [limits, limitName] of [
    [{ maxMemoryBytes: 191 }, "maxMemoryBytes"],
    [{ maxMemoryBytes: 383 }, "maxMemoryBytes"],
    [{ maxFrames: 1 }, "maxFrames"],
    [{ maxPixelsPerFrame: 15 }, "maxPixelsPerFrame"]
  ] as const) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(interlace(Array(4).fill(frame()), "lowpass=off", "gray", budget), { limitName });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU work and cancels within a wide frame", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop interlace");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(interlace([frame(65536, 4), frame(65536, 4)], "lowpass=off", "gray", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unsupported formats and mismatched frame dimensions", async () => {
  for (const [frames, format] of [[[frame(), frame(2, 2)], "gray"], [[frame(), frame()], "yuv420p"]] as const) {
    await assert.rejects(interlace([...frames], "lowpass=off", format, new MediaBudgetTracker()), /interlace:/);
  }
});
