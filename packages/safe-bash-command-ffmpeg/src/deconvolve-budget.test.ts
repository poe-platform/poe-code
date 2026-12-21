import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { convolve } from "./convolve.js";

function frame(size = 8, impulse = false) {
  const data = new Uint8Array(size * size * 4), pixels = new Uint8Array(size * size * 3);
  for (let plane = 0; plane < 3; plane++) {
    if (impulse) pixels[plane * size * size + (size / 2 + plane - 1) * size + size / 2 + 1] = [1, 128, 255][plane]!;
    else for (let i = 0; i < size * size; i++) pixels[plane * size * size + i] = (i + plane * 37) % 256;
  }
  return { width: size, height: size, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { width: size, height: size, rgba: data, pixels, format: 5, colorspace: 5, fullRange: 0 } };
}

it("normalizes each selected impulse, reverses the shift and divides by noise before truncation", async () => {
  const source = frame(), impulse = frame(8, true), before = source.native.pixels.slice();
  for (const planes of [1, 6, 7]) for (const noise of [0, 0.25, 0.5, 1]) {
    const [output] = await convolve([[source], [impulse]], `planes=${planes}:noise=${noise}`, new MediaBudgetTracker(), undefined, "deconvolve");
    const expected = before.slice();
    for (let plane = 0; plane < 3; plane++) {
      if (!(planes & (1 << plane))) continue;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        expected[plane * 64 + y * 8 + x] = Math.trunc(before[plane * 64 + ((y + plane - 1 + 8) % 8) * 8 + (x + 1) % 8]! / (1 + noise));
      }
    }
    assert.deepEqual(output!.native!.pixels, expected);
    assert.deepEqual(output!.data, scaleVideoPicture(output!, 8, 8));
    assert.equal(output!.native!.rgba, output!.data);
    assert.equal(output!.ptsSeconds, source.ptsSeconds);
    assert.equal(output!.durationSeconds, source.durationSeconds);
    assert.equal(output!.keyframe, source.keyframe);
    assert.deepEqual(source.native.pixels, before);
  }
});

it("bounds all live output planes and converter scratch, retaining caller memory on failure", async () => {
  const source = frame(), impulse = frame(8, true), bytes = 64 * 7, scratch = 64 * 14 + 128;
  for (const maxMemoryBytes of [bytes - 1, bytes + scratch - 1, 2 * bytes + scratch - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maxMemoryBytes + 17 });
    budget.allocateMemory(17);
    await assert.rejects(convolve([[source, source], [impulse]], "", budget, undefined, "deconvolve"), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 17);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2 * bytes + scratch });
  await convolve([[source, source], [impulse]], "", budget, undefined, "deconvolve");
  assert.equal(budget.getStats().peakMemoryBytes, 2 * bytes + scratch);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * bytes);
  const limited = new MediaBudgetTracker({ maxFrames: 1 });
  await assert.rejects(convolve([[source, source], [impulse]], "", limited, undefined, "deconvolve"), { limitName: "maxFrames" });
  assert.equal(limited.getStats().currentMemoryBytes, 0);
});

it("meters work and observes cancellation during scanning, transformation and conversion", async () => {
  for (const cancel of [false, true]) for (const stop of [3, 7, 26, 27, 33]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop deconvolution");
    let checks = 0, timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => {
      if (++checks !== stop) return;
      if (cancel) timer = setImmediate(() => controller.abort(reason));
      else throw reason;
    };
    try {
      await assert.rejects(convolve([[frame(128)], [frame(128, true)]], "", budget, controller.signal, "deconvolve"), error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    } finally { clearImmediate(timer); }
  }
});

it("preserves disabled planes without scratch and rejects unsupported kernels with the filter name", async () => {
  const source = frame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  assert.equal((await convolve([[source], [source]], "planes=0", budget, undefined, "deconvolve"))[0], source);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
  for (const impulse of [frame(), { ...frame(), native: { ...frame().native, pixels: new Uint8Array(192) } }]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(convolve([[source], [impulse]], "", budget, undefined, "deconvolve"), /deconvolve:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
