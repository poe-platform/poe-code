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
  const { frames: output } = await bwdif([input, input], "send_frame:tff", "gray", budget);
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
  const { frames: output } = await bwdif([input], "mode=send_frame", "gray", new MediaBudgetTracker());
  assert.deepEqual(output[0]!.data, input.data);
  assert.deepEqual(output[0]!.native!.pixels, new Uint8Array(16).fill(73));
});

it("rejects unsupported formats, undersized planes and changing dimensions", async () => {
  for (const [frames, format] of [[[frame(), frame(3, 4)], "gray"], [[frame(2, 4)], "gray"],
    [[frame(4, 3)], "gray"], [[frame()], "yuv420p"]] as const) {
    await assert.rejects(bwdif([...frames], "mode=send_frame", format, new MediaBudgetTracker()), /bwdif:/);
  }
});

for (const mode of ["send_field", "1", ""]) {
  it(`charges both output fields for ${mode || "default mode"}`, async () => {
    const input = frame();
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 416 });
    const { frames: output, frameRateFactor } = await bwdif([input], mode, "gray", budget);
    assert.equal(frameRateFactor, 2);
    assert.equal(output.length, 2);
    for (const result of output) {
      assert.deepEqual(result.data, input.data);
      assert.notEqual(result.data, input.data);
      assert.equal(result.durationSeconds, 0.125);
    }
    assert.notEqual(output[0]!.data, output[1]!.data);
    assert.equal(budget.getStats().currentMemoryBytes, 416);
  });
}

it("bounds the second field and releases only its own memory on failure", async () => {
  for (const limits of [{ maxMemoryBytes: 430 }, { maxFrames: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(16);
    await assert.rejects(bwdif([frame()], "send_field", "gray", budget), {
      limitName: "maxFrames" in limits ? "maxFrames" : "maxMemoryBytes"
    });
    assert.equal(budget.getStats().currentMemoryBytes, 16);
  }
});

it("preserves progressive frames between interlaced frames without allocating copies", async () => {
  const progressive = { ...frame(), ptsSeconds: 0.25 };
  const input = [
    { ...frame(), ptsSeconds: 0, interlaced: true, topFieldFirst: true },
    progressive,
    { ...frame(), ptsSeconds: 0.5, interlaced: true, topFieldFirst: false }
  ];
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4 * 208 });
  const { frames: output } = await bwdif(input, "send_field:auto:interlaced", "gray", budget);
  assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.125, 0.25, 0.5, 0.625]);
  assert.deepEqual(output.map(frame => frame.durationSeconds), [0.125, 0.125, 0.25, 0.125, 0.125]);
  assert.equal(output[2], progressive);
  assert.equal(budget.getStats().currentMemoryBytes, 4 * 208);
});

it("honors cancellation while reconstructing the second field", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController();
  const reason = new Error("stop second field");
  const recordFrame = budget.recordFrame.bind(budget);
  let fields = 0;
  budget.recordFrame = (width, height) => {
    recordFrame(width, height);
    if (++fields === 2) setImmediate(() => controller.abort(reason));
  };
  await assert.rejects(bwdif([frame(8192, 4)], "send_field", "gray", budget, controller.signal), error => error === reason);
  assert.equal(fields, 2);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("honors cancellation while bypassing progressive frames", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController();
  const reason = new Error("stop progressive bypass");
  setImmediate(() => controller.abort(reason));
  await assert.rejects(bwdif(Array(8192).fill(frame()), "send_field:auto:interlaced", "gray", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
