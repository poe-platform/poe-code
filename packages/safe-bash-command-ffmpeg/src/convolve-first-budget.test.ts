import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { convolve } from "./convolve.js";

function frame(width = 8, height = 8) {
  const pixels = new Uint8Array(width * height * 3), data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 5, fullRange: 0 } };
}

function impulse(width = 8, height = 8) {
  const result = frame(width, height);
  for (let plane = 0; plane < 3; plane++) {
    result.native.pixels[plane * width * height + height / 2 * width + width / 2] = 128;
  }
  return result;
}

it("holds separate first kernels for selected planes and ignores later impulses", async () => {
  const main = frame(), kernel = frame();
  for (let i = 0; i < main.native.pixels.length; i++) main.native.pixels[i] = i;
  kernel.native.pixels[4 * 8 + 5] = 1;
  kernel.native.pixels[64 + 5 * 8 + 4] = 255;
  // The disabled plane deliberately has no impulse mass.
  const frames = [main, { ...main, ptsSeconds: 0.25 }, { ...main, ptsSeconds: 0.5 }];
  const output = await convolve([frames, [kernel, frame(2, 2)]], "planes=3:impulse=first:noise=0", new MediaBudgetTracker());
  for (const [index, result] of output.entries()) {
    assert.equal(result.ptsSeconds, frames[index]!.ptsSeconds);
    assert.equal(result.durationSeconds, 0.25);
    assert.equal(result.native!.rgba, result.data);
    assert.notEqual(result.native!.pixels, main.native.pixels);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      assert.equal(result.native!.pixels[y * 8 + x], main.native.pixels[y * 8 + (x + 7) % 8]);
      assert.equal(result.native!.pixels[64 + y * 8 + x], main.native.pixels[64 + ((y + 7) % 8) * 8 + x]);
      assert.equal(result.native!.pixels[128 + y * 8 + x], main.native.pixels[128 + y * 8 + x]);
    }
  }
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  assert.deepEqual(main.native.pixels, Uint8Array.from({ length: 192 }, (_, i) => i));
});

it("reserves retained first-mode outputs and conversion scratch before allocating", async () => {
  const source = frame(), kernel = impulse();
  const retained = 2 * 64 * 7, scratch = 64 * 14 + 128;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: retained + scratch });
  await convolve([[source, source], [kernel]], "impulse=first:noise=0", budget);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
  assert.equal(budget.getStats().peakMemoryBytes, retained + scratch);
  for (const maximum of [64 * 7 - 1, 64 * 7 + scratch - 1, retained + scratch - 1]) {
    const limited = new MediaBudgetTracker({ maxMemoryBytes: 200 + maximum });
    limited.allocateMemory(200);
    await assert.rejects(convolve([[source, source], [kernel]], "impulse=first:noise=0", limited), { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, 200);
  }
});

it("meters first-impulse scanning, pixel transforms, and RGBA conversion", async () => {
  for (const stop of [4, 12, 18, 27, 34]) {
    const budget = new MediaBudgetTracker(), reason = new Error("convolve work exhausted");
    budget.allocateMemory(200);
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(convolve([[frame(128, 128)], [impulse(128, 128)]], "impulse=first", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("cancels inside first-impulse processing and releases output and scratch", async () => {
  for (const stop of [4, 28]) {
    const controller = new AbortController(), budget = new MediaBudgetTracker();
    const reason = new Error("stop first impulse");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) setImmediate(() => controller.abort(reason)); };
    await assert.rejects(convolve([[frame(128, 128)], [impulse(128, 128)]], "impulse=first", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
