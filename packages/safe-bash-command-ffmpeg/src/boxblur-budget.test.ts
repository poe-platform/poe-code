import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { boxblur } from "./boxblur.js";
import fixtures from "./fixtures/boxblur-yuv.json" with { type: "json" };

function frame(width = 8, height = 8) {
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 251);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
}

it("preserves timing, input ownership and native plane identity", async () => {
  const source = frame();
  source.native.pixels.set(Buffer.from(fixtures[0]!.inputHex, "hex").subarray(0, 192));
  const original = source.native.pixels.slice();
  const budget = new MediaBudgetTracker();
  const output = await boxblur([source, source], "1:1", "yuv444p", budget);
  for (const result of output) {
    assert.equal(result.ptsSeconds, 1.25);
    assert.equal(result.durationSeconds, 0.25);
    assert.equal(result.native!.rgba, result.data);
    assert.deepEqual(Buffer.from(result.native!.pixels), Buffer.from(fixtures[0]!.expectedHex, "hex").subarray(0, 192));
  }
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  assert.deepEqual(source.native.pixels, original);
  assert.equal(budget.getStats().decodedFrames, 2);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * (192 + 256));
});

it("inherits luma settings for subsampled chroma and alpha and honors named plane options", async () => {
  const source = frame();
  source.native.format = 33;
  const luma = Buffer.from(fixtures[0]!.inputHex, "hex").subarray(0, 64);
  const blurred = Buffer.from(fixtures[0]!.expectedHex, "hex").subarray(0, 64);
  const chroma = Buffer.alloc(16); chroma[0] = 90;
  const blurredChroma = Buffer.from([40, 20, 0, 0, 20, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  source.native.pixels = Buffer.concat([luma, chroma, chroma, luma]);
  for (const [argument, y, uv, a] of [
    ["1:1", blurred, blurredChroma, blurred],
    ["luma_radius=1:luma_power=1:chroma_power=0:alpha_power=0", blurred, chroma, luma],
    ["lr=1:lp=0:cr=1:cp=1:ar=1:ap=1", luma, blurredChroma, blurred],
    ["lr=1:lp=1:cr=0:ar=0", blurred, chroma, luma],
    ["lr=1:lp=1:cr=cw/4:ar=h/8", blurred, blurredChroma, blurred],
    ["1:1:1:-1:1:-1", blurred, blurredChroma, blurred]
  ] as const) {
    const [output] = await boxblur([source], argument, "yuva420p", new MediaBudgetTracker());
    assert.deepEqual(Buffer.from(output!.native!.pixels), Buffer.concat([y, uv, uv, a]), argument);
  }
});

it("validates chroma radii against subsampled dimensions", async () => {
  const source = frame(); source.native.format = 33;
  await assert.rejects(boxblur([source], "1:1:3:1", "yuva420p", new MediaBudgetTracker()), /boxblur: invalid radius/);
});

it("releases temporary buffers between frames and restores reservations on limits", async () => {
  const source = frame();
  const retained = source.native.pixels.length + source.data.length;
  const budget = new MediaBudgetTracker();
  await boxblur([source, source], "1:1", "yuv444p", budget);
  const peak = budget.getStats().peakMemoryBytes;
  assert.equal(budget.getStats().currentMemoryBytes, retained * 2);
  for (const limits of [{ maxMemoryBytes: retained - 1 }, { maxMemoryBytes: peak - 1 }, { maxFrames: 1 }, { maxPixelsPerFrame: 63 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(1);
    await assert.rejects(boxblur([source, source], "1:1", "yuv444p", limited), /maxMemoryBytes|maxFrames|maxPixelsPerFrame/);
    assert.equal(limited.getStats().currentMemoryBytes, 1);
  }
});

it("checks CPU and yields for cancellation during repeated passes", async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController(), budget = new MediaBudgetTracker();
    const reason = new Error("stop boxblur");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 6) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    budget.allocateMemory(1);
    await assert.rejects(boxblur([frame(64, 64)], "1:2147483647", "yuv444p", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 1);
  }
});

it("bypasses disabled frames without allocating", async () => {
  const source = frame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  for (const argument of ["0:2", "2:0", "1:1:enable=0", "1:1:enable=lt(t,1)"]) {
    assert.equal((await boxblur([source], argument, "yuv444p", budget))[0], source);
  }
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});
