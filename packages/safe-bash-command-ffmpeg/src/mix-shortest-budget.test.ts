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

it("retains and meters only the two shortest outputs in either input order", async () => {
  const source = inputs();
  const before = structuredClone(source);
  const retained = 2 * 16 * 16 * 7;
  const limit = retained + 16 * 16 * 14 + 128;
  for (const [first, second] of [source, [...source].reverse()]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: limit, maxFrames: 2 });
    const output = await mix(first!, second!, "inputs=2:duration=shortest", budget);
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25]);
    assert.deepEqual(output.map(frame => frame.native!.pixels[0]), [70, 72]);
    assert.equal(budget.getStats().decodedFrames, 2);
    assert.equal(budget.getStats().currentMemoryBytes, retained);
    assert.equal(budget.getStats().peakMemoryBytes, limit);
    for (const limits of [{ maxMemoryBytes: limit - 1 }, { maxFrames: 1 }, { maxPixelsPerFrame: 255 }]) {
      const limited = new MediaBudgetTracker(limits);
      limited.allocateMemory(1);
      await assert.rejects(mix(first!, second!, "duration=shortest", limited), /maxMemoryBytes|maxFrames|maxPixelsPerFrame/);
      assert.equal(limited.getStats().currentMemoryBytes, 1);
    }
  }
  assert.deepEqual(source, before);
});

it("accepts the numeric shortest duration", async () => {
  const [first, second] = inputs();
  const output = await mix(first!, second!, "duration=1", new MediaBudgetTracker());
  assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25]);
});

it("honors CPU and cancellation during shortest mixing and releases failed output", async () => {
  const [first, second] = inputs(128);
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error(cancel ? "cancel shortest mix" : "CPU limit");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(mix(first!, second!, "duration=shortest", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("produces no frames when either shortest input is empty", async () => {
  const [frames] = inputs();
  for (const pair of [[frames!, []], [[], frames!]]) {
    assert.deepEqual(await mix(pair[0]!, pair[1]!, "duration=shortest", new MediaBudgetTracker({ maxMemoryBytes: 0 })), []);
  }
});
