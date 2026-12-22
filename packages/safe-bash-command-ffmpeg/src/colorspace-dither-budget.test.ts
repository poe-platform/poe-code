import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { colorspace } from "./colorspace.js";

const options = "iall=bt709:all=bt601-6-625:format=yuv444p";
function frame(width = 8, height = 6) {
  const data = new Uint8Array(width * height * 4), pixels = new Uint8Array(width * height * 6);
  const words = new DataView(pixels.buffer);
  for (let i = 0; i < width * height * 3; i++) words.setUint16(i * 2, 512, true);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 68, fullRange: 0, colorspace: 1 } };
}

for (const dither of ["none", "fsb"]) {
  const argument = `${options}:dither=${dither}`;
  it(`bounds retained frames, lookup tables, diffusion rows and scaler memory (${dither})`, async () => {
    const source = frame(), before = source.native.pixels.slice();
    const retained = 8 * 6 * 7, tables = 32768 * 4, errors = dither === "fsb" ? (8 + 2) * 24 : 0;
    const scaler = retained + 128;
    const peak = 200 + tables + retained * 2 + Math.max(errors, scaler);
    for (const maxMemoryBytes of [200 + tables - 1, 200 + tables + retained - 1,
      200 + tables + retained + errors - 1, peak - 1]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes });
      budget.allocateMemory(200);
      await assert.rejects(colorspace([source, source], argument, budget), { limitName: "maxMemoryBytes" });
      assert.equal(budget.getStats().currentMemoryBytes, 200);
    }
    const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
    budget.allocateMemory(200);
    const outputs = await colorspace([source, source], argument, budget);
    assert.equal(budget.getStats().peakMemoryBytes, peak);
    assert.equal(budget.getStats().currentMemoryBytes, 200 + retained * 2);
    for (const output of outputs) {
      assert.equal(output.ptsSeconds, source.ptsSeconds);
      assert.equal(output.durationSeconds, source.durationSeconds);
      assert.equal(output.native!.format, 5);
      assert.equal(output.native!.colorspace, 5);
      assert.equal(output.native!.rgba, output.data);
    }
    assert.notEqual(outputs[0]!.native!.pixels, outputs[1]!.native!.pixels);
    assert.deepEqual(outputs[0]!.native!.pixels, outputs[1]!.native!.pixels);
    assert.deepEqual(source.native.pixels, before);
    assert.deepEqual(source.data, new Uint8Array(source.data.length));
  });

  it(`charges cumulative pixel work and frame admission (${dither})`, async () => {
    for (const limits of [{ maxSamplesPerTrack: 3 * 8 * 6 * 2 - 1 }, { maxPixelsPerFrame: 47 }, { maxFrames: 1 }]) {
      const budget = new MediaBudgetTracker(limits);
      budget.allocateMemory(200);
      await assert.rejects(colorspace([frame(), frame()], argument, budget), { limitName: Object.keys(limits)[0] });
      assert.equal(budget.getStats().currentMemoryBytes, 200);
    }
  });

  it(`checks CPU and yields during lookup generation and pixel work (${dither})`, async () => {
    for (const stage of ["lookup", "pixels"]) for (const cancel of [false, true]) {
      const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop colorspace");
      budget.allocateMemory(200);
      let checks = 0, timer: ReturnType<typeof setImmediate> | undefined;
      budget.checkCpu = () => {
        const processingPixels = budget.getStats().currentMemoryBytes > 200 + 32768 * 4;
        if ((stage === "pixels" ? processingPixels : !processingPixels) && ++checks === 3) {
          if (cancel) timer = setImmediate(() => controller.abort(reason));
          else throw reason;
        }
      };
      try {
        await assert.rejects(colorspace([frame(128, 128)], argument, budget, controller.signal), error => error === reason);
      } finally { clearImmediate(timer); }
      assert.ok(checks <= 4);
      assert.equal(budget.getStats().currentMemoryBytes, 200);
    }
  });
}

it("honors pre-aborted conversion before allocating tables", async () => {
  const budget = new MediaBudgetTracker(), reason = new Error("already stopped");
  await assert.rejects(colorspace([frame()], options, budget, AbortSignal.abort(reason)), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("rejects unsupported presets, dithering and stale native samples", async () => {
  for (const suffix of ["all=unknown", "iall=unknown", "dither=ordered", "fast=1", "range=pc", "format=yuv420p"]) {
    await assert.rejects(colorspace([frame()], `${options}:${suffix}`, new MediaBudgetTracker()), /colorspace:/);
  }
  const source = frame();
  source.native.rgba = source.data.slice();
  const budget = new MediaBudgetTracker();
  await assert.rejects(colorspace([source], options, budget), /retained 10-bit YUV444P/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("explicit component options take precedence over presets regardless of order", async () => {
  const source = frame();
  const explicit = "ispace=bt709:space=bt470bg:iprimaries=bt709:primaries=bt470bg:itrc=bt709:trc=smpte170m:irange=tv:range=tv:format=yuv444p";
  const [expected] = await colorspace([source], explicit, new MediaBudgetTracker());
  for (const argument of [`${explicit}:iall=bt601-6-625:all=bt709`, `iall=bt601-6-625:all=bt709:${explicit}`]) {
    const [actual] = await colorspace([source], argument, new MediaBudgetTracker());
    assert.deepEqual(actual!.native!.pixels, expected!.native!.pixels);
  }
});
