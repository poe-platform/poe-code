import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yaepblur } from "./yaepblur.js";

function frame(width = 32, height = 32) {
  const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 251);
  const data = new Uint8Array(pixels.length);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 79, colorspace: 5, fullRange: 0 } };
}

it("reserves both output buffers and width-only scratch, releasing scratch between frames", async () => {
  const source = frame(), original = source.native.pixels.slice();
  const retained = source.data.length + source.native.pixels.length, scratch = source.width * 16;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: retained * 2 + scratch });
  const output = await yaepblur([source, source], "r=2:s=2048:p=1", "yuva444p", budget);
  assert.equal(budget.getStats().peakMemoryBytes, retained * 2 + scratch);
  assert.equal(budget.getStats().currentMemoryBytes, retained * 2);
  assert.equal(budget.getStats().decodedFrames, 2);
  for (const result of output) {
    assert.equal(result.ptsSeconds, source.ptsSeconds);
    assert.equal(result.durationSeconds, source.durationSeconds);
    assert.equal(result.native!.rgba, result.data);
    assert.deepEqual(result.native!.pixels.subarray(1024), original.subarray(1024));
  }
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  assert.deepEqual(source.native.pixels, original);
});

it("restores existing memory reservations on allocation, frame, or pixel limits", async () => {
  const source = frame(), retained = source.data.length * 2, scratch = source.width * 16;
  for (const limits of [
    { maxMemoryBytes: 200 + retained - 1 },
    { maxMemoryBytes: 200 + retained + scratch - 1 },
    { maxMemoryBytes: 200 + retained * 2 + scratch - 1 },
    { maxFrames: 1 }, { maxPixelsPerFrame: 1023 }
  ]) {
    const budget = new MediaBudgetTracker(limits);
    budget.allocateMemory(200);
    await assert.rejects(yaepblur([source, source], "", "yuva444p", budget), /maxMemoryBytes|maxFrames|maxPixelsPerFrame/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("meters sample work and stops during initialization and filtering", async () => {
  for (const stop of [7, 9, 12]) {
    const source = frame(128, 128), budget = new MediaBudgetTracker();
    budget.allocateMemory(200);
    let checks = 0;
    const reason = new Error("sample work exhausted");
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(yaepblur([source], "r=64", "yuva444p", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("yields for cancellation during sample work and between bypassed frames", async () => {
  for (const planes of [1, 0]) {
    const source = frame(128, 128), controller = new AbortController(), budget = new MediaBudgetTracker();
    const reason = new Error("stop yaepblur");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === (planes ? 7 : 1)) setImmediate(() => controller.abort(reason)); };
    await assert.rejects(yaepblur([source, source], `r=64:p=${planes}`, "yuva444p", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bypasses disabled filtering without reserving memory", async () => {
  const source = frame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 0 });
  for (const argument of ["p=0", "r=0", "enable=0"]) {
    assert.equal((await yaepblur([source], argument, "yuva444p", budget))[0], source);
  }
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("keeps sample work linear as the radius grows", async () => {
  const source = frame(64, 64), checks: number[] = [];
  for (const radius of [1, 32]) {
    const budget = new MediaBudgetTracker();
    let count = 0;
    budget.checkCpu = () => { count++; };
    await yaepblur([source], `r=${radius}`, "yuva444p", budget);
    checks.push(count);
  }
  assert.ok(checks[1]! <= checks[0]! * 2, `${checks}`);
});

it("clips oversized windows on a single row and updates grayscale RGB channels equally", async () => {
  const data = Uint8Array.from([10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255]);
  const source = { data, width: 3, height: 1, ptsSeconds: 0, durationSeconds: 1, keyframe: true };
  // Radius clamps to one. Edge means are 15 and 25, variances 25; the center stays 20.
  const [output] = await yaepblur([source], "r=2147483647:s=128", "gray", new MediaBudgetTracker());
  assert.deepEqual([...output!.data], [14, 14, 14, 255, 20, 20, 20, 255, 25, 25, 25, 255]);
  assert.deepEqual([...data], [10, 10, 10, 255, 20, 20, 20, 255, 30, 30, 30, 255]);
});

it("filters selected alpha while leaving color planes untouched", async () => {
  const source = frame(3, 1);
  source.native.pixels.set([10, 20, 30], 9);
  const [output] = await yaepblur([source], "r=1:p=8", "yuva444p", new MediaBudgetTracker());
  assert.deepEqual(output!.native!.pixels.subarray(0, 9), source.native.pixels.subarray(0, 9));
  assert.deepEqual([...output!.native!.pixels.subarray(9)], [14, 20, 25]);
});
