import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { noiseUniform } from "./noise-uniform.js";

function frame(width = 8, height = 8) {
  const pixels = new Uint8Array(width * height * 4).fill(128);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 79, colorspace: 5, fullRange: 0 } };
}

it("reserves bounded plane tables and retained output before allocation", async () => {
  const input = frame();
  const temporaryBytes = 5120 + 4096 * 2 + 288;
  const outputBytes = input.data.length + input.native.pixels.length;
  for (const maxMemoryBytes of [temporaryBytes - 1, temporaryBytes + outputBytes - 1]) {
    const rejectedBudget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(noiseUniform([input], "c3s=42:c3f=u", rejectedBudget),
      { limitName: "maxMemoryBytes" });
    rejectedBudget.allocateMemory(maxMemoryBytes);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: temporaryBytes + 2 * outputBytes });
  const output = await noiseUniform([input, input], "c3s=42:c3f=u", budget);
  assert.equal(budget.getStats().peakMemoryBytes, temporaryBytes + 2 * outputBytes);
  assert.deepEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  assert.deepEqual(output[0]!.native!.pixels.subarray(0, 8 * 8 * 3), input.native.pixels.subarray(0, 8 * 8 * 3));
  assert.equal(output[0]!.ptsSeconds, 1.25);
  assert.equal(output[0]!.durationSeconds, 0.25);
  assert.equal(output[0]!.native!.rgba, output[0]!.data);
  assert.ok(input.native.pixels.every(value => value === 128));
  // Temporary state was released, leaving room for exactly its reservation.
  budget.allocateMemory(temporaryBytes);
});

it("wraps static row and column offsets at 4096 without growing noise tables", async () => {
  for (const [width, height] of [[4100, 1], [1, 4100]]) {
    const input = frame(width, height);
    const [output] = await noiseUniform([input], "c0s=99:c0f=u", new MediaBudgetTracker());
    assert.deepEqual(output!.native!.pixels.subarray(4096, 4100), output!.native!.pixels.subarray(0, 4));
  }
});

it("checks CPU during table initialization and pixel processing", async () => {
  for (const failAt of [2, 8]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("noise CPU budget");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === failAt) throw reason; };
    await assert.rejects(noiseUniform([frame(256, 256)], "c0s=12:c0f=u", budget), error => error === reason);
    assert.equal(checks, failAt);
  }
});

it("cooperates with cancellation while initializing tables and processing pixels", async () => {
  for (const scheduleAt of [1, 7]) {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop noise");
    let checks = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => { if (++checks === scheduleAt) timer = setImmediate(() => controller.abort(reason)); };
    try {
      await assert.rejects(noiseUniform([frame(256, 256)], "c0s=12:c0f=u", budget, controller.signal), error => error === reason);
    } finally { clearImmediate(timer); }
  }
});

it("rejects stale or unsupported native planes", async () => {
  const input = frame();
  input.native.rgba = new Uint8Array(input.data.length);
  await assert.rejects(noiseUniform([input], "c0s=12:c0f=u", new MediaBudgetTracker()), /retained 8-bit YUVA444P/);
  input.native.rgba = input.data;
  input.native.format = 0;
  await assert.rejects(noiseUniform([input], "c0s=12:c0f=u", new MediaBudgetTracker()), /retained 8-bit YUVA444P/);
});
