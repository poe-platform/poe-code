import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { estdif } from "./estdif.js";

function frame(width = 32, height = 32) {
  const pixels = Uint8Array.from({ length: width * height }, (_, n) => n % 251);
  const data = new Uint8Array(width * height * 4);
  for (let p = 0; p < pixels.length; p++) {
    data[p * 4] = data[p * 4 + 1] = data[p * 4 + 2] = pixels[p]!;
    data[p * 4 + 3] = 255;
  }
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    interlaced: true, topFieldFirst: false,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 0 } };
}

it("charges only retained output and preserves input storage, clocks and color metadata", async () => {
  const input = frame();
  const original = structuredClone(input);
  const bytes = input.width * input.height * 5 + 128;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2 * bytes, maxFrames: 2 });
  const output = await estdif([input, input], "frame:auto", "gray", budget);
  assert.deepEqual(input, original);
  assert.equal(budget.getStats().peakMemoryBytes, 2 * bytes);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * bytes);
  for (const value of output) {
    assert.notEqual(value.data, input.data);
    assert.equal(value.ptsSeconds, input.ptsSeconds);
    assert.equal(value.durationSeconds, input.durationSeconds);
    assert.equal(value.native!.fullRange, 0);
    assert.equal(value.native!.colorspace, 0);
    assert.equal((value as typeof input).interlaced, false);
    for (let y = 1; y < input.height; y += 2) {
      const start = y * input.width;
      assert.deepEqual(value.native!.pixels.subarray(start, start + input.width), input.native.pixels.subarray(start, start + input.width));
    }
  }
});

it("reads current RGBA after an upstream filter invalidates retained pixels", async () => {
  const input = frame();
  const stale = { ...input, native: { ...input.native, rgba: new Uint8Array(0), pixels: new Uint8Array(input.native.pixels.length) } };
  const [retained] = await estdif([input], "frame:tff", "gray", new MediaBudgetTracker());
  const [fallback] = await estdif([stale], "frame:tff", "gray", new MediaBudgetTracker());
  assert.deepEqual(fallback!.data, retained!.data);
});

it("releases its own allocations when memory, frame or pixel limits reject output", async () => {
  const bytes = 32 * 32 * 5 + 128;
  for (const limits of [{ maxMemoryBytes: bytes - 1 }, { maxMemoryBytes: bytes + 17 }, { maxFrames: 1 }, { maxPixelsPerFrame: 1023 }]) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(17);
    await assert.rejects(estdif([frame(), frame()], "frame", "gray", budget), { name: "MediaLimitExceededError" });
    assert.equal(budget.getStats().currentMemoryBytes, 17);
  }
});

it("checks work and cancels within edge search, releasing unfinished output", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop edge search");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        if (cancel) setTimeout(() => controller.abort(reason), 0);
        else throw reason;
      }
    };
    await assert.rejects(estdif([frame(256, 256)], "frame", "gray", budget, controller.signal), error => error === reason);
    assert.ok(checks >= 4);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bypasses progressive frames without allocating output and rejects unsupported input", async () => {
  const input = { ...frame(), interlaced: false };
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  assert.equal((await estdif([input], "frame:auto:interlaced", "gray", budget))[0], input);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  await assert.rejects(estdif([frame(4, 2)], "frame", "gray", budget), /at least 3 rows/);
  await assert.rejects(estdif([input], "frame", "rgb24", budget), /only 8-bit gray/);
});

it("checks the budget before reading each row, including narrow frames", async () => {
  const input = frame(1, 5);
  const budget = new MediaBudgetTracker();
  const reason = new Error("row budget exhausted");
  let reads = 0;
  input.native.pixels = new Proxy(input.native.pixels, {
    get(target, key) { reads++; return Reflect.get(target, key, target); }
  });
  budget.checkCpu = () => { if (reads > 0) throw reason; };
  await assert.rejects(estdif([input], "frame:tff", "gray", budget), error => error === reason);
  assert.equal(reads, 1);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("validates middle cost and accepts its bounds and positional form", async () => {
  for (const argument of ["frame:mcost=0", "frame:mcost=50", "0:0:0:1:2:2:30:1:1"]) {
    await estdif([frame()], argument, "gray", new MediaBudgetTracker());
  }
  for (const value of ["-1", "51", "NaN", "Infinity", "0.5"]) {
    await assert.rejects(estdif([frame()], `frame:mcost=${value}`, "gray", new MediaBudgetTracker()), /estdif/);
  }
});
