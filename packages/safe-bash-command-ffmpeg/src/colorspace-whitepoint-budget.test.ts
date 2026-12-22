import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { colorspace } from "./colorspace.js";

const options = "iall=bt470m:all=bt709";
function frame(width = 8, height = 6) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, fullRange: 0, colorspace: 5 } };
}

it("releases lookup tables and scaler scratch while retaining independently owned output frames", async () => {
  const source = frame(), before = source.native.pixels.slice(), budget = new MediaBudgetTracker();
  const outputs = await colorspace([source, source], options, budget);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * 8 * 6 * 7);
  assert.equal(budget.getStats().peakMemoryBytes, 131072 + 3 * 8 * 6 * 7 + 128);
  assert.equal(budget.getStats().decodedFrames, 2);
  assert.deepEqual(source.native.pixels, before);
  assert.notEqual(outputs[0]!.native!.pixels, outputs[1]!.native!.pixels);
  for (const output of outputs) {
    assert.equal(output.native!.rgba, output.data);
    assert.equal(output.native!.colorspace, 1);
    assert.equal(output.ptsSeconds, source.ptsSeconds);
    assert.equal(output.durationSeconds, source.durationSeconds);
  }
});

it("bounds LUT, live output, and scaler allocations without releasing prior input reservations", async () => {
  for (const maxMemoryBytes of [201, 200 + 131072, 200 + 131072 + 8 * 6 * 7]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(200);
    await assert.rejects(colorspace([frame(), frame()], options, budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("charges converted frame and pixel limits", async () => {
  for (const limits of [{ maxFrames: 1 }, { maxPixelsPerFrame: 47 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(colorspace([frame(), frame()], options, budget), /maxFrames|maxPixelsPerFrame/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

for (const during of ["table", "pixels"] as const) {
  it(`honors CPU limits and cancellation during white-point ${during}`, async () => {
    for (const abort of [false, true]) {
      const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop white-point conversion");
      budget.allocateMemory(200);
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === (during === "table" ? 3 : 36)) {
          if (abort) setImmediate(() => controller.abort(reason));
          else throw reason;
        }
      };
      await assert.rejects(colorspace([frame(128, 128)], options, budget, controller.signal), error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 200);
    }
  });
}

it("defaults to Bradford, respects explicit options over presets, and bypasses correction in fast mode", async () => {
  const source = frame();
  const [implicit] = await colorspace([source], options, new MediaBudgetTracker());
  const [explicit] = await colorspace([source], `${options}:wpadapt=bradford`, new MediaBudgetTracker());
  assert.deepEqual(implicit!.native!.pixels, explicit!.native!.pixels);
  const [overridden] = await colorspace([source], `${options}:ispace=bt709:iprimaries=bt709:itrc=bt709`, new MediaBudgetTracker());
  assert.deepEqual(overridden!.native!.pixels, source.native.pixels);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4096 });
  await colorspace([source], `${options}:fast=1`, budget);
  assert.equal(budget.getStats().currentMemoryBytes, 8 * 6 * 7);
});

it("rejects unknown adaptation and presets before allocating", async () => {
  for (const argument of [`${options}:wpadapt=unknown`, "iall=unknown:all=bt709"]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(colorspace([frame()], argument, budget), /unsupported/);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});
