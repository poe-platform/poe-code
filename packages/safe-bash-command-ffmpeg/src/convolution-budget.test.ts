import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { convolution } from "./convolution.js";

function frame(width = 8, height = 8) {
  const pixels = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 256);
  const data = new Uint8Array(pixels.length);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 79, colorspace: 5, fullRange: 0 } };
}
const filter = "3m=0 1 0 1 4 1 0 1 0:3rdiv=0.125:3bias=6";

it("charges bounded kernels and all retained frames before allocation", async () => {
  const input = frame();
  const outputBytes = input.data.length + input.native.pixels.length;
  const kernelBytes = 4 * 9 * 4;
  for (const maxMemoryBytes of [kernelBytes - 1, kernelBytes + outputBytes - 1, kernelBytes + 2 * outputBytes - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(convolution([input, input], filter, budget), { limitName: "maxMemoryBytes" });
    budget.allocateMemory(maxMemoryBytes);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: kernelBytes + 2 * outputBytes });
  const output = await convolution([input, input], filter, budget);
  assert.equal(budget.getStats().peakMemoryBytes, kernelBytes + 2 * outputBytes);
  assert.equal(output[0]!.ptsSeconds, input.ptsSeconds);
  assert.equal(output[0]!.durationSeconds, input.durationSeconds);
  assert.equal(output[0]!.native!.rgba, output[0]!.data);
  assert.deepEqual(output[0]!.native!.pixels.subarray(0, 3 * 64), input.native.pixels.subarray(0, 3 * 64));
  assert.deepEqual(input.native.pixels, frame().native.pixels);
  budget.allocateMemory(kernelBytes);
});

it("checks CPU during copying and convolution and releases rejected output", async () => {
  for (const failAt of [2, 8, 14]) {
    const maxMemoryBytes = 4 * 9 * 4 + 256 * 256 * 8;
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    const reason = new Error("convolution CPU limit");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === failAt) throw reason; };
    await assert.rejects(convolution([frame(256, 256)], filter, budget), error => error === reason);
    assert.equal(checks, failAt);
    budget.allocateMemory(maxMemoryBytes);
  }
});

it("cooperatively cancels pixel work with the original reason", async () => {
  for (const scheduleAt of [1, 8]) {
    const controller = new AbortController();
    const reason = new Error("stop convolution");
    const budget = new MediaBudgetTracker();
    let checks = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => { if (++checks === scheduleAt) timer = setImmediate(() => controller.abort(reason)); };
    try {
      await assert.rejects(convolution([frame(256, 256)], filter, budget, controller.signal), error => error === reason);
    } finally { clearImmediate(timer); }
  }
});

it("clips each plane after applying its reciprocal divisor and bias", async () => {
  const input = frame(1, 1);
  input.native.pixels.set([10, 100, 200, 255]);
  const [output] = await convolution([input],
    "0bias=-20:1rdiv=0.5:1bias=0.5:2rdiv=2:3m=0 1 0 1 4 1 0 1 0", new MediaBudgetTracker());
  assert.deepEqual(output!.native!.pixels, new Uint8Array([0, 51, 255, 255]));
});

it("rejects invalid kernels, options, and stale native planes", async () => {
  for (const argument of ["0m=1 2", "0m=0 0 0 0 NaN 0 0 0 0", "0rdiv=-1", "1bias=NaN", "3mode=row", "4bias=1", "0m=0 0 0 0 2147483648 0 0 0 0"]) {
    await assert.rejects(convolution([frame()], argument, new MediaBudgetTracker()), /convolution:/);
  }
  const input = frame();
  input.native.rgba = new Uint8Array(input.data.length);
  await assert.rejects(convolution([input], filter, new MediaBudgetTracker()), /retained 8-bit YUVA444P/);
  input.native.rgba = input.data;
  input.native.format = 0;
  await assert.rejects(convolution([input], filter, new MediaBudgetTracker()), /retained 8-bit YUVA444P/);
});
