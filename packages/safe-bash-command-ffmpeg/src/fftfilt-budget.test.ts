import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { fftfilt } from "./fftfilt.js";

function frame(format = 5, width = 32, height = 16) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height * (format === 8 ? 1 : 3)).fill(100);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 5, fullRange: 0 } };
}

it("retains independent native samples, matching RGBA and metadata without changing input", async () => {
  for (const format of [5, 8]) {
    const source = frame(format), budget = new MediaBudgetTracker();
    const output = await fftfilt([source, source], "7:13:21", undefined, budget);
    for (const value of output) {
      assert.equal(value.ptsSeconds, source.ptsSeconds);
      assert.equal(value.durationSeconds, source.durationSeconds);
      assert.equal(value.native!.colorspace, source.native.colorspace);
      assert.equal(value.native!.rgba, value.data);
      assert.deepEqual(value.native!.pixels, source.native.pixels.map((v, i) => v + [7, 13, 21][Math.floor(i / 512)]!));
      assert.deepEqual(value.data, scaleVideoPicture(value, source.width, source.height));
    }
    assert.deepEqual(source.native.pixels, new Uint8Array(source.native.pixels.length).fill(100));
    assert.deepEqual(source.data, new Uint8Array(source.data.length));
    assert.equal(budget.getStats().currentMemoryBytes, 2 * (source.data.length + source.native.pixels.length));
  }
});

it("admits output and conversion scratch and preserves caller reservations on failure", async () => {
  const source = frame(), bytes = source.data.length + source.native.pixels.length;
  for (const limit of [bytes - 1, bytes + 1, 2 * bytes - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 100 + limit });
    budget.allocateMemory(100);
    await assert.rejects(fftfilt([source, source], "7:13:21", undefined, budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("bounds pixel work and cleans up when CPU checks fail", async () => {
  for (const stop of [9, 15, 20]) {
    const budget = new MediaBudgetTracker(), reason = new Error("CPU exhausted");
    budget.allocateMemory(100);
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(fftfilt([frame(5, 256, 256)], "7:13:21", undefined, budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
});

it("yields to cancellation during pixel processing", async () => {
  const controller = new AbortController(), budget = new MediaBudgetTracker(), reason = new Error("stop fftfilt");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 15) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(fftfilt([frame(5, 256, 256)], "7:13:21", undefined, budget, controller.signal), error => error === reason);
  assert.ok(checks >= 15);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects stale native layouts and pre-abort without releasing caller reservations", async () => {
  const source = frame();
  for (const invalid of [frame(2), { ...source, data: source.data.slice() },
    { ...source, native: { ...source.native, pixels: new Uint8Array(1) } }]) {
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(100);
    await assert.rejects(fftfilt([source, invalid], "7:13:21", undefined, budget), /fftfilt:/);
    assert.equal(budget.getStats().currentMemoryBytes, 100);
  }
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  await assert.rejects(fftfilt([source], "", undefined, budget, AbortSignal.abort()));
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});

it("converts varying planes across a partial final chunk without changing color rendering", async () => {
  const source = frame(5, 67, 65);
  for (let i = 0; i < source.native.pixels.length; i++) source.native.pixels[i] = i % 256;
  const [output] = await fftfilt([source], "7:13:21", undefined, new MediaBudgetTracker());
  assert.deepEqual(output!.native!.pixels, source.native.pixels.map((v, i) =>
    Math.min(255, v + [7, 13, 21][Math.floor(i / (67 * 65))]!)));
  assert.deepEqual(output!.data, scaleVideoPicture(output!, source.width, source.height));
});

it("evaluates N once for init and per output frame for frame, including inherited weights", async () => {
  const source = frame();
  for (const evaluation of ["", ":eval=init", ":eval=frame"]) {
    const budget = new MediaBudgetTracker();
    const output = await fftfilt([source, source, source], `weight_Y=N/2${evaluation}`, undefined, budget);
    for (const [index, value] of output.entries()) {
      assert.deepEqual(value.native!.pixels, new Uint8Array(source.native.pixels.length)
        .fill(evaluation === ":eval=frame" ? index * 50 : 0));
    }
    assert.equal(budget.getStats().currentMemoryBytes, 3 * (source.data.length + source.native.pixels.length));
  }
});

it("releases prior frames and expression storage when a later weight is not finite", async () => {
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  await assert.rejects(fftfilt([frame(), frame()], "eval=frame:weight_Y=1/(1-N)", undefined, budget), /fftfilt/);
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});

it("admits expression storage before compilation and cooperates during long expressions", async () => {
  const argument = `weight_Y=${"1+".repeat(8192)}N:eval=frame`;
  const limited = new MediaBudgetTracker({ maxMemoryBytes: 1024 });
  limited.allocateMemory(100);
  await assert.rejects(fftfilt([frame()], argument, undefined, limited), /maxMemoryBytes/);
  assert.equal(limited.getStats().currentMemoryBytes, 100);

  const budget = new MediaBudgetTracker(), controller = new AbortController();
  const reason = new Error("stop compiling weights");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(fftfilt([frame()], argument, undefined, budget, controller.signal), error => error === reason);
  assert.equal(checks, 2);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
