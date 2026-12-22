import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yadif } from "./yadif.js";

function frame(width = 16, height = 12) {
  const pixels = Uint8Array.from({ length: width * height }, (_, n) => 30 + n % width + Math.floor(n / width) % 2 * 3);
  const data = new Uint8Array(width * height * 4);
  for (let n = 0; n < pixels.length; n++) {
    data.fill(pixels[n]!, n * 4, n * 4 + 3);
    data[n * 4 + 3] = 255;
  }
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    interlaced: true, topFieldFirst: false,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 0 } };
}

it("reserves only retained output, preserves input and retains color metadata", async () => {
  const input = frame(), original = structuredClone(input);
  const bytes = input.width * input.height * 5 + 128;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 4 * bytes, maxFrames: 4 });
  const { frames, rateMultiplier } = await yadif([input, { ...input, ptsSeconds: 1.5 }], "send_field", "gray", budget);
  assert.equal(rateMultiplier, 2);
  assert.deepEqual(input, original);
  assert.deepEqual(frames.map(f => f.ptsSeconds), [1.25, 1.375, 1.5, 1.625]);
  assert.equal(budget.getStats().currentMemoryBytes, 4 * bytes);
  assert.equal(budget.getStats().peakMemoryBytes, 4 * bytes);
  for (const [index, value] of frames.entries()) {
    assert.notEqual(value.data, input.data);
    assert.equal(value.durationSeconds, 0.125);
    assert.equal(value.native!.fullRange, 0);
    assert.equal(value.native!.colorspace, 0);
    assert.equal((value as typeof input).interlaced, false);
    for (let y = (index + 1) % 2; y < input.height; y += 2) {
      const start = y * input.width;
      assert.deepEqual(value.native!.pixels.subarray(start, start + input.width), input.native.pixels.subarray(start, start + input.width));
    }
  }
});

it("bypasses progressive frames in a mixed clip while preserving field timestamps", async () => {
  const input = { ...frame(), interlaced: false };
  const { frames } = await yadif([input, { ...frame(), ptsSeconds: 1.5 }, { ...input, ptsSeconds: 1.75 }],
    "send_field:auto:interlaced", "gray", new MediaBudgetTracker());
  assert.equal(frames[0], input);
  assert.deepEqual(frames.map(f => [f.ptsSeconds, f.durationSeconds]), [[1.25, 0.25], [1.5, 0.125], [1.625, 0.125], [1.75, 0.25]]);
});

it("uses current RGBA after an upstream edit invalidates retained pixels", async () => {
  const input = frame();
  const stale = { ...input, native: { ...input.native, rgba: new Uint8Array(0), pixels: new Uint8Array(input.native.pixels.length) } };
  const retained = await yadif([input, input], "send_field:tff", "gray", new MediaBudgetTracker());
  const fallback = await yadif([stale, stale], "send_field:tff", "gray", new MediaBudgetTracker());
  assert.deepEqual(fallback.frames.map(f => f.data), retained.frames.map(f => f.data));
});

it("releases only its allocations when memory, frame or pixel limits reject output", async () => {
  const bytes = 16 * 12 * 5 + 128;
  for (const [limits, limitName] of [
    [{ maxMemoryBytes: bytes - 1 }, "maxMemoryBytes"],
    [{ maxMemoryBytes: 2 * bytes + 17 }, "maxMemoryBytes"],
    [{ maxFrames: 1 }, "maxFrames"],
    [{ maxPixelsPerFrame: 191 }, "maxPixelsPerFrame"]
  ] as const) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(17);
    await assert.rejects(yadif([frame(), frame()], "send_field", "gray", budget), { limitName });
    assert.equal(budget.getStats().currentMemoryBytes, 17);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 7 });
  const progressive = { ...frame(), interlaced: false };
  await assert.rejects(yadif([progressive], "send_field:auto:1", "gray", budget), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU and cancellation within reconstruction and progressive bypass", async () => {
  for (const bypass of [false, true]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop yadif");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    const input = bypass ? Array.from({ length: 8192 }, () => ({ ...frame(3, 3), interlaced: false })) : [frame(256, 256)];
    await assert.rejects(yadif(input, `send_field:auto:${bypass ? 1 : 0}`, "gray", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unsupported options, formats, undersized planes and changing dimensions", async () => {
  for (const argument of ["mode=-1", "mode=0.5", "mode=2", "parity=wrong", "parity=2", "deint=2", "unknown=1", "0:0:0:extra"]) {
    await assert.rejects(yadif([frame()], argument, "gray", new MediaBudgetTracker()), /yadif:/);
  }
  for (const [frames, format] of [[[frame(), frame(3, 4)], "gray"], [[frame(2, 4)], "gray"],
    [[frame(4, 2)], "gray"], [[frame()], "yuv420p"]] as const) {
    await assert.rejects(yadif([...frames], "", format, new MediaBudgetTracker()), /yadif:/);
  }
});
