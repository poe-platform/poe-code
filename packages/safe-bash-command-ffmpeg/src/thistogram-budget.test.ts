import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { thistogram } from "./thistogram.js";

const options = "slide=picture:width=4:components=1:envelope=1:ecolor=0x204080";
const data = Uint8Array.from({ length: 128 * 64 * 4 }, (_, i) => i % 256);
const frames = Array.from({ length: 4 }, (_, n) => ({
  width: 128, height: 64, data, ptsSeconds: n / 4, durationSeconds: 0.25, keyframe: true
}));

it("reserves the histogram and canvas before allocation and retains only completed output", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 5120 });
  const output = await thistogram(frames, options, "gbrp", budget);
  assert.equal(output.length, 1);
  assert.equal(output[0]!.ptsSeconds, 0.75);
  assert.equal(output[0]!.durationSeconds, 0.25);
  assert.equal(budget.getStats().peakMemoryBytes, 5120);
  assert.equal(budget.getStats().currentMemoryBytes, output[0]!.data.byteLength);
  for (const maxMemoryBytes of [1023, 5119, 9215]) {
    const limited = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(thistogram([...frames, ...frames], options, "gbrp", limited), /maxMemoryBytes/);
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
});

it("emits independent completed pictures and releases an incomplete final picture", async () => {
  const budget = new MediaBudgetTracker();
  const output = await thistogram([...frames, ...frames, frames[0]!], options, "gbrp", budget);
  assert.equal(output.length, 2);
  assert.notEqual(output[0]!.data, output[1]!.data);
  assert.deepEqual(output[0]!.data, output[1]!.data);
  assert.equal(budget.getStats().currentMemoryBytes, 8192);
  const partial = new MediaBudgetTracker();
  assert.deepEqual(await thistogram(frames.slice(0, 3), options, "gbrp", partial), []);
  assert.equal(partial.getStats().currentMemoryBytes, 0);
});

it("rejects excessive dimensions and frame counts before canvas allocation", async () => {
  for (const limits of [{ maxPixelsPerFrame: 1023 }, { maxFrames: 0 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(thistogram(frames, options, "gbrp", budget), /maxPixelsPerFrame|maxFrames/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU and cancellation in the input scan and every output plane", async () => {
  // Entry/frame/canvas checks, two source chunks, then G/B/R plane processing.
  for (const stop of [3, 4, 5, 6, 7, 9, 23]) {
    for (const cancel of [false, true]) {
      const controller = new AbortController(), reason = new Error("stop thistogram");
      const budget = new MediaBudgetTracker();
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === stop) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(thistogram(frames, options, "gbrp", budget, controller.signal), error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  }
  const controller = new AbortController();
  controller.abort();
  const budget = new MediaBudgetTracker();
  await assert.rejects(thistogram(frames, options, "gbrp", budget, controller.signal));
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("rejects unsupported options and formats without allocating", async () => {
  for (const argument of ["width=8193", "width=-1", "width=NaN", "envelope=2", "ec=bad-color", "unknown=1", "4", "slide=1", "components=7"]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(thistogram(frames, `${options}:${argument}`, "gbrp", budget));
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
  await assert.rejects(thistogram(frames, options, "yuv444p", new MediaBudgetTracker()), /GBRP/);
});
