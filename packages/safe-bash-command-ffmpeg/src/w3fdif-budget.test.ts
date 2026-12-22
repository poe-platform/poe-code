import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { w3fdif } from "./w3fdif.js";

function frame(width = 4, height = 4) {
  const pixels = new Uint8Array(width * height).fill(73), data = new Uint8Array(width * height * 4);
  for (let n = 0; n < pixels.length; n++) {
    data.fill(pixels[n]!, n * 4, n * 4 + 3);
    data[n * 4 + 3] = 255;
  }
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 5, fullRange: 1 } };
}

for (const mode of ["field", "1", "frame", "0"]) {
  it(`reserves output planes and preserves input for mode=${mode}`, async () => {
    const input = frame(), count = mode === "frame" || mode === "0" ? 1 : 2;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: count * (5 * 16 + 128) });
    const output = await w3fdif([input], `mode=${mode}`, "gray", budget);
    assert.equal(output.length, count);
    for (const [index, result] of output.entries()) {
      assert.deepEqual(result.data, input.data);
      assert.notEqual(result.data, input.data);
      assert.deepEqual(result.native!.pixels, input.native.pixels);
      assert.equal(result.ptsSeconds, input.ptsSeconds + index * 0.125);
      assert.equal(result.durationSeconds, input.durationSeconds / count);
    }
    assert.equal(budget.getStats().currentMemoryBytes, count * 208);
    assert.equal(budget.getStats().peakMemoryBytes, count * 208);
    assert.deepEqual(input.native.pixels, new Uint8Array(16).fill(73));
  });
}

it("bounds both fields and releases only its own failed allocations", async () => {
  for (const [limits, limitName] of [
    [{ maxMemoryBytes: 207 + 100 }, "maxMemoryBytes"],
    [{ maxMemoryBytes: 415 + 100 }, "maxMemoryBytes"],
    [{ maxFrames: 1 }, "maxFrames"],
    [{ maxPixelsPerFrame: 15 }, "maxPixelsPerFrame"]
  ] as const) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(100);
    await assert.rejects(w3fdif([frame()], "", "gray", budget), { limitName });
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("checks CPU work and cancels inside a wide frame", async () => {
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop w3fdif");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(w3fdif([frame(65536, 4)], "", "gray", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("uses current RGBA when an upstream filter invalidates the native plane", async () => {
  const input = frame();
  input.native.pixels.fill(0);
  input.native.rgba = new Uint8Array(0);
  const output = await w3fdif([input], "", "gray", new MediaBudgetTracker());
  assert.deepEqual(output[0]!.data, input.data);
  assert.deepEqual(output[0]!.native!.pixels, new Uint8Array(16).fill(73));
});

it("rejects unsupported formats, undersized planes and changing dimensions", async () => {
  for (const [frames, format] of [[[frame(), frame(3, 4)], "gray"], [[frame(4, 2)], "gray"],
    [[frame()], "yuv420p"]] as const) {
    await assert.rejects(w3fdif([...frames], "", format, new MediaBudgetTracker()), /w3fdif:/);
  }
  for (const option of ["mode=2", "parity=2", "deint=2", "filter=2", "unknown=1", "simple:field:auto:all:extra"]) {
    await assert.rejects(w3fdif([frame()], option, "gray", new MediaBudgetTracker()), /w3fdif:/);
  }
});

it("keeps progressive frames between interlaced frames without copying their planes", async () => {
  const first = { ...frame(), interlaced: true, topFieldFirst: true, ptsSeconds: 0 };
  const progressive = { ...frame(), ptsSeconds: 0.25 };
  const last = { ...first, ptsSeconds: 0.5, topFieldFirst: false };
  const budget = new MediaBudgetTracker();
  const output = await w3fdif([first, progressive, last], "deint=interlaced", "gray", budget);
  assert.deepEqual(output.map(value => value.ptsSeconds), [0, 0.125, 0.25, 0.5, 0.625]);
  assert.ok(output.every(value => value.durationSeconds === 0.125));
  assert.equal(output[2]!.data, progressive.data);
  assert.equal(progressive.durationSeconds, 0.25);
  assert.equal(budget.getStats().currentMemoryBytes, 4 * 208 + 128);
});

it("honors cancellation while reconstructing the second field", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController();
  const reason = new Error("stop second field");
  budget.checkCpu = () => {
    if (budget.getStats().decodedFrames === 2) controller.abort(reason);
  };
  await assert.rejects(w3fdif([frame(1024, 4)], "", "gray", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
