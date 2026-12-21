import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { fftfilt } from "./fftfilt.js";
import { formatYuv } from "./format-yuv.js";

function frame(width = 67, height = 65) {
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : i % 256);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true };
}

it("negotiates GBRP before filtering across a partial final chunk and preserves input", async () => {
  const source = frame(), input = source.data.slice(), budget = new MediaBudgetTracker();
  const [actual] = await fftfilt([source], "7:13:21", "gbrp", budget);
  const converted = await formatYuv(source, "yuv444p");
  const [expected] = await fftfilt([converted], "7:13:21", "yuv444p", new MediaBudgetTracker());
  assert.deepEqual(actual, expected);
  assert.deepEqual(source.data, input);
  assert.equal(actual!.native!.format, 5);
  assert.equal(actual!.native!.fullRange, 0);
  assert.equal(actual!.native!.rgba, actual!.data);
  assert.deepEqual(actual!.data, scaleVideoPicture(actual!, source.width, source.height));
  assert.equal(budget.getStats().currentMemoryBytes, source.width * source.height * 7);
});

it("admits GBRP conversion storage before allocation and releases failed output reservations", async () => {
  const source = frame(16, 16), outputBytes = 16 * 16 * 7, scratchBytes = 16 * 16 * 21 + 128;
  for (const limit of [outputBytes - 1, outputBytes + scratchBytes - 1, outputBytes * 2 + scratchBytes - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 100 + "7:13:21".length * 256 + 1024 + limit });
    budget.allocateMemory(100);
    await assert.rejects(fftfilt([source, source], "7:13:21", "gbrp", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
  for (const limits of [{ maxPixelsPerFrame: 255 }, { maxFrames: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(100);
    await assert.rejects(fftfilt([source, source], "7:13:21", "gbrp", budget), /maxPixelsPerFrame|maxFrames/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("checks CPU limits during GBRP conversion and filtering", async () => {
  for (const stop of [1, 2, 4]) {
    const budget = new MediaBudgetTracker(), reason = new Error("CPU exhausted");
    budget.allocateMemory(100);
    let checks = 0;
    budget.checkCpu = () => { if (budget.getStats().currentMemoryBytes > 128 * 128 * 7 && ++checks === stop) throw reason; };
    await assert.rejects(fftfilt([frame(128, 128)], "7:13:21", "gbrp", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("yields to cancellation during GBRP conversion without releasing caller memory", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop conversion");
  budget.allocateMemory(100);
  let checks = 0;
  budget.checkCpu = () => { if (budget.getStats().currentMemoryBytes > 128 * 128 * 7 && ++checks === 1) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(fftfilt([frame(128, 128)], "7:13:21", "gbrp", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});
