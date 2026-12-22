import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { selectivecolor } from "./selectivecolor.js";

function frame(width = 256, height = 256) {
  const data = new Uint8Array(width * height * 4).fill(128);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels: data, rgba: data, width, height, format: 26, colorspace: 0, fullRange: 0 } };
}

it("charges every retained frame against the memory limit", async () => {
  const input = frame(8, 8);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: input.data.byteLength - 1 });
  input.data[0] = 255;
  await assert.rejects(selectivecolor([input], "reds=0.5", budget), { limitName: "maxMemoryBytes" });
  assert.equal(input.data[0], 255);
  const scratchBytes = 9 * 4 * Float32Array.BYTES_PER_ELEMENT;
  const admitted = new MediaBudgetTracker({ maxMemoryBytes: 2 * input.data.byteLength + scratchBytes });
  const output = await selectivecolor([input, input], "reds=0.5", admitted);
  assert.equal(admitted.getStats().peakMemoryBytes, 2 * input.data.byteLength + scratchBytes);
  assert.equal(admitted.getStats().currentMemoryBytes, 2 * input.data.byteLength);
  assert.notEqual(output[0]!.data, input.data);
  assert.notEqual(output[0]!.data, output[1]!.data);
  assert.equal(output[0]!.ptsSeconds, input.ptsSeconds);
  assert.equal(output[0]!.durationSeconds, input.durationSeconds);
  assert.equal(output[0]!.native, undefined);
  assert.equal(input.data[0], 255);
});

it("checks CPU while processing a frame", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("selectivecolor CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  await assert.rejects(selectivecolor([frame()], "greens=0.5", budget), error => error === reason);
  assert.equal(checks, 4);
});

it("yields for cancellation within a frame", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop selectivecolor");
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(selectivecolor([frame()], "blues=0.5", budget, controller.signal), error => error === reason);
  } finally { clearImmediate(timer); }
});

it("combines primary ranges, clips corrections, rounds ties to even, and leaves alpha and tied maxima unchanged", async () => {
  const input = frame(5, 1);
  input.data.set([255, 0, 0, 7, 0, 255, 0, 63, 0, 0, 255, 127, 100, 100, 20, 191, 255, 255, 255, 255]);
  const [output] = await selectivecolor([input], "reds=0.5 -0.5 0:greens=-1 1 0:blues=0 -1 1", new MediaBudgetTracker());
  assert.deepEqual(Array.from(output!.data), [127, 128, 0, 7, 255, 0, 0, 63, 0, 255, 0, 127, 100, 100, 20, 191, 255, 255, 255, 255]);
});
