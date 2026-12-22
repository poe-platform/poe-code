import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, yuv420pToRgba } from "@poe-code/mp4-ast";
import { delogo } from "./delogo.js";

function fixture(width = 32, height = 32) {
  const size = width * height;
  const pixels = Uint8Array.from({ length: size * 3 }, (_, i) => i % 251);
  const data = new Uint8Array(size * 4);
  return { width, height, data, ptsSeconds: 0.5, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

it("reserves delogo frames and conversion scratch and releases failed reservations", async () => {
  const frame = fixture();
  const outputBytes = frame.data.length + frame.native.pixels.length;
  for (const maxMemoryBytes of [7, outputBytes + 8, outputBytes + 8 + Math.min(frame.width * frame.height, 4096) * 4 - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(delogo([frame], "3:3:6:6", "yuv444p", budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("retains exact planes, matching RGBA, and timing without changing the source", async () => {
  const frame = fixture(), before = frame.native.pixels.slice();
  const budget = new MediaBudgetTracker();
  const [output] = await delogo([frame], "3:3:6:6", "yuv444p", budget);
  assert.ok(output?.native);
  const size = frame.width * frame.height, pixels = output.native.pixels;
  assert.deepEqual(frame.native.pixels, before);
  assert.equal(output.native.rgba, output.data);
  assert.equal(output.ptsSeconds, frame.ptsSeconds);
  assert.equal(output.durationSeconds, frame.durationSeconds);
  assert.deepEqual(output.data, yuv420pToRgba(pixels.subarray(0, size), pixels.subarray(size, size * 2),
    pixels.subarray(size * 2), frame.width, frame.height, 0, 0, false));
  assert.equal(budget.getStats().currentMemoryBytes, 8 + output.data.length + pixels.length);
  assert.equal(budget.getStats().decodedFrames, 3);
});

it("charges each plane and rejects oversized frames before copying", async () => {
  const frame = fixture();
  for (const limits of [{ maxPixelsPerFrame: 100 }, { maxFrames: 2 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(delogo([frame], "3:3:6:6", "yuv444p", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU and cancellation during copying, each plane, and conversion", async () => {
  const frame = fixture(256, 256), before = frame.native.pixels.slice();
  for (const stop of [1, 4, 12, 30, 45, 60, 70]) {
    const budget = new MediaBudgetTracker(), reason = new Error("stop delogo");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(delogo([frame], "1:1:254:254", "yuv444p", budget), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const controller = new AbortController(), reason = new Error("cancel delogo");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 30) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(delogo([frame], "1:1:254:254", "yuv444p", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  assert.deepEqual(frame.native.pixels, before);
});
