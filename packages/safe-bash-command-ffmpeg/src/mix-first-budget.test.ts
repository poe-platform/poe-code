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

it("uses the first input duration, retaining only budgeted mixed frames", async () => {
  const source = inputs();
  const before = structuredClone(source);
  for (const reverse of [false, true]) {
    const [first, second] = reverse ? [source[1]!, source[0]!] : [source[0]!, source[1]!];
    const retained = first.length * 16 * 16 * 7;
    const limit = retained + 16 * 16 * 14 + 128;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: limit, maxFrames: 4 });
    const output = await mix(first, second, "inputs=2:duration=first", budget);
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75].slice(0, first.length));
    assert.deepEqual(output.map(frame => frame.native!.pixels[0]), [70, 72, 73, 74].slice(0, first.length));
    assert.equal(budget.getStats().decodedFrames, first.length);
    assert.equal(budget.getStats().currentMemoryBytes, retained);
    assert.equal(budget.getStats().peakMemoryBytes, limit);
    for (const limits of [{ maxMemoryBytes: limit - 1 }, { maxFrames: first.length - 1 }, { maxPixelsPerFrame: 255 }]) {
      const limited = new MediaBudgetTracker(limits);
      limited.allocateMemory(1);
      await assert.rejects(mix(first, second, "duration=first", limited), /maxMemoryBytes|maxFrames|maxPixelsPerFrame/);
      assert.equal(limited.getStats().currentMemoryBytes, 1);
    }
  }
  assert.deepEqual(source, before);
  assert.deepEqual(await mix(source[0]!, [], "duration=first", new MediaBudgetTracker({ maxMemoryBytes: 0 })), []);
});

it("checks CPU and cancellation during first-duration pixel work and releases failed output", async () => {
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
    await assert.rejects(mix(first!, second!, "duration=first", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unsupported mix options and incompatible frames", async () => {
  for (const argument of ["inputs=3", "duration=invalid", "unknown=1"]) {
    const [first, second] = inputs();
    await assert.rejects(mix(first!, second!, argument, new MediaBudgetTracker()), /mix:/);
  }
  for (const change of [
    (frame: MediaVideoFrame) => ({ ...frame, width: frame.width + 1 }),
    (frame: MediaVideoFrame) => ({ ...frame, ptsSeconds: NaN }),
    (frame: MediaVideoFrame) => { const { native: ignoredNative, ...rest } = frame; return rest; }
  ]) {
    const [first, second] = inputs();
    second![0] = change(second![0]!);
    await assert.rejects(mix(first!, second!, "", new MediaBudgetTracker()), /mix:/);
  }
});
