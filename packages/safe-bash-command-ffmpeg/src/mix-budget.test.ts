import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { mix } from "./mix.js";

function inputs(width = 16): MediaVideoFrame[][] {
  return [2, 4].map((count, input) => Array.from({ length: count }, (_, index) => {
    const data = new Uint8Array(width * width * 4);
    const pixels = new Uint8Array(width * width * 3).fill(20 + input * 100 + index * 2);
    return { width, height: width, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
      native: { pixels, rgba: data, width, height: width, format: 5, colorspace: 5, fullRange: 0 } };
  }));
}

it("holds the final input frame without mutating it and charges every output", async () => {
  const source = inputs();
  const before = structuredClone(source);
  const retained = 4 * 16 * 16 * 7;
  const limit = retained + 16 * 16 * 14 + 128;
  for (const reverse of [false, true]) {
    const [first, second] = reverse ? [source[1]!, source[0]!] : [source[0]!, source[1]!];
    const budget = new MediaBudgetTracker({ maxMemoryBytes: limit, maxFrames: 4 });
    const output = await mix(first, second, "inputs=2:duration=longest", budget);
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75]);
    assert.deepEqual(output.map(frame => frame.native!.pixels[0]), [70, 72, 73, 74]);
    assert.equal(budget.getStats().decodedFrames, 4);
    assert.equal(budget.getStats().currentMemoryBytes, retained);
    assert.equal(budget.getStats().peakMemoryBytes, limit);
    for (const limits of [{ maxMemoryBytes: limit - 1 }, { maxFrames: 3 }, { maxPixelsPerFrame: 255 }]) {
      const limited = new MediaBudgetTracker(limits);
      limited.allocateMemory(1);
      await assert.rejects(mix(first, second, "", limited), /maxMemoryBytes|maxFrames|maxPixelsPerFrame/);
      assert.equal(limited.getStats().currentMemoryBytes, 1);
    }
  }
  assert.deepEqual(source, before);
  assert.deepEqual(await mix(source[0]!, [], "", new MediaBudgetTracker({ maxMemoryBytes: 0 })), []);
});

it("checks CPU and cancellation during pixel work and releases failed output", async () => {
  const [first, second] = inputs(128);
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error(cancel ? "cancel mix" : "CPU limit");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(mix(first!, second!, "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unsupported options and incompatible frames", async () => {
  for (const argument of ["inputs=3", "duration=invalid", "unknown=1"]) {
    const [first, second] = inputs();
    await assert.rejects(mix(first!, second!, argument, new MediaBudgetTracker()), /mix:/);
  }
  for (const change of [
    (frame: MediaVideoFrame) => ({ ...frame, width: frame.width + 1 }),
    (frame: MediaVideoFrame) => ({ ...frame, ptsSeconds: NaN }),
    (frame: MediaVideoFrame) => ({ ...frame, native: { ...frame.native!, format: 0 } })
  ]) {
    const [first, second] = inputs();
    second![0] = change(second![0]!);
    await assert.rejects(mix(first!, second!, "", new MediaBudgetTracker()), /mix:/);
  }
});
