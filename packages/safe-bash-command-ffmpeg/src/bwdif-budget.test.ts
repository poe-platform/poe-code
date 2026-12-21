import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { bwdif } from "./bwdif.js";

function frame(width = 4, height = 4) {
  const pixels = new Uint8Array(width * height).fill(73), data = new Uint8Array(width * height * 4);
  for (let n = 0; n < pixels.length; n++) {
    data.fill(pixels[n]!, n * 4, n * 4 + 3);
    data[n * 4 + 3] = 255;
  }
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 5, fullRange: 1 } };
}

it("charges retained output without copying the clip or mutating input", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2 * (5 * 16 + 128) });
  const output = await bwdif([input, input], "send_frame:tff", "gray", budget);
  for (const result of output) {
    assert.deepEqual(result.data, input.data);
    assert.notEqual(result.data, input.data);
    assert.deepEqual(result.native!.pixels, input.native.pixels);
    assert.equal(result.ptsSeconds, input.ptsSeconds);
    assert.equal(result.durationSeconds, input.durationSeconds);
  }
  assert.equal(budget.getStats().currentMemoryBytes, 416);
  assert.equal(budget.getStats().peakMemoryBytes, 416);
  assert.deepEqual(input.native.pixels, new Uint8Array(16).fill(73));
});

it("bounds frames, pixels, and retained memory and releases failed output", async () => {
  for (const [limits, limitName] of [
    [{ maxMemoryBytes: 207 }, "maxMemoryBytes"],
    [{ maxMemoryBytes: 415 }, "maxMemoryBytes"],
    [{ maxFrames: 1 }, "maxFrames"],
    [{ maxPixelsPerFrame: 15 }, "maxPixelsPerFrame"]
  ] as const) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(bwdif([frame(), frame()], "mode=send_frame", "gray", budget), { limitName });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU work and cancels inside a wide frame", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop bwdif");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(bwdif([frame(65536, 4)], "mode=send_frame", "gray", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("uses current RGBA when an upstream filter invalidates the native plane", async () => {
  const input = frame();
  input.native.pixels.fill(0);
  input.native.rgba = new Uint8Array(0);
  const output = await bwdif([input], "mode=send_frame", "gray", new MediaBudgetTracker());
  assert.deepEqual(output[0]!.data, input.data);
  assert.deepEqual(output[0]!.native!.pixels, new Uint8Array(16).fill(73));
});

it("rejects unsupported formats, undersized planes and changing dimensions", async () => {
  for (const [frames, format] of [[[frame(), frame(3, 4)], "gray"], [[frame(2, 4)], "gray"],
    [[frame(4, 3)], "gray"], [[frame()], "yuv420p"]] as const) {
    await assert.rejects(bwdif([...frames], "mode=send_frame", format, new MediaBudgetTracker()), /bwdif:/);
  }
});
