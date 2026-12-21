import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { chromanr } from "./chromanr.js";

function frame(width = 64, height = 64) {
  const pixels = new Uint8Array(width * height * 4).fill(128);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 79, colorspace: 0, fullRange: 0 } };
}

it("reserves chromanr planes and RGBA output before allocating storage", async () => {
  const input = frame(8, 6);
  const bytes = input.native.pixels.length + input.data.length;
  await assert.rejects(chromanr([input], "", new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 })),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes * 2 });
  const outputs = await chromanr([input, input], "stepw=2:steph=2", budget);
  assert.equal(budget.getStats().peakMemoryBytes, bytes * 2);
  for (const output of outputs) {
    assert.equal(output.ptsSeconds, input.ptsSeconds);
    assert.equal(output.durationSeconds, input.durationSeconds);
    assert.equal(output.native!.rgba, output.data);
    assert.notEqual(output.native!.pixels, input.native.pixels);
    assert.deepEqual(output.native!.pixels, input.native.pixels);
  }
  assert.notEqual(outputs[0]!.native!.pixels, outputs[1]!.native!.pixels);
  assert.ok(input.native.pixels.every(value => value === 128));
});

it("checks CPU inside chromanr's sampling loop", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker();
  const reason = new Error("chromanr CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw reason; };
  await assert.rejects(chromanr([input], "sizew=100:sizeh=100", budget), error => error === reason);
  assert.equal(checks, 3);
  assert.ok(input.native.pixels.every(value => value === 128));
});

it("yields for cancellation while chromanr is sampling", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop chromanr");
  let checks = 0;
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { if (++checks === 3) timer = setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(chromanr([frame()], "sizew=100:sizeh=100", budget, controller.signal),
      error => error === reason);
  } finally { clearImmediate(timer); }
});

it("rejects stale or unsupported chromanr native planes", async () => {
  const input = frame(8, 6);
  input.native.rgba = new Uint8Array(input.data.length);
  await assert.rejects(chromanr([input], "", new MediaBudgetTracker()), /retained 8-bit YUV444P/);
  input.native.rgba = input.data;
  input.native.format = 0;
  await assert.rejects(chromanr([input], "", new MediaBudgetTracker()), /retained 8-bit YUV444P/);
});

it("rejects a pre-aborted signal before reserving memory", async () => {
  const controller = new AbortController();
  const reason = new Error("already stopped");
  controller.abort(reason);
  const budget = new MediaBudgetTracker();
  await assert.rejects(chromanr([frame()], "", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("uses strict distance and per-plane thresholds with a twice-counted center", async () => {
  const input = frame(3, 1);
  input.native.pixels.set([100, 100, 100, 100, 130, 160, 100, 140, 180, 20, 30, 40]);
  for (const distance of ["manhattan", "euclidean"]) {
    const threshold = distance === "manhattan" ? 70 : 50;
    for (const [options, expected] of [
      [`thres=${threshold}`, [100, 130, 160, 100, 140, 180]],
      [`thres=${threshold + 1}`, [110, 130, 150, 113, 140, 167]],
      ["thres=200:threu=30", [100, 130, 160, 100, 140, 180]],
      ["thres=200:threv=40", [100, 130, 160, 100, 140, 180]],
      ["thres=200:threy=1", [110, 130, 150, 113, 140, 167]]
    ] as const) {
      const [output] = await chromanr([input], `sizew=1:sizeh=1:distance=${distance}:${options}`, new MediaBudgetTracker());
      assert.deepEqual([...output!.native!.pixels], [100, 100, 100, ...expected, 20, 30, 40]);
    }
  }
});

it("starts stepped sampling at each clipped edge and supports positional options", async () => {
  const input = frame(3, 1);
  input.native.pixels.set([100, 100, 100, 100, 130, 160, 100, 140, 180, 20, 30, 40]);
  const [output] = await chromanr([input], "200:2:1:2:1:200:200:200:manhattan", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [100, 100, 100, 120, 130, 140, 127, 140, 153, 20, 30, 40]);
});
