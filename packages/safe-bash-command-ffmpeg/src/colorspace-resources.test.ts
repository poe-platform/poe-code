import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { colorspace } from "./colorspace.js";

const options = "ispace=bt709:space=smpte170m:irange=tv:range=tv:iprimaries=bt709:primaries=bt709:itrc=bt709:trc=bt709:format=yuv444p:fast=0";
function frame(width = 128, height = 128) {
  const pixels = new Uint8Array(width * height * 3).fill(128);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 1, fullRange: 0 } };
}

it("accounts for retained colorspace planes and RGBA views across frames", async () => {
  const input = frame(8, 6);
  const bytes = input.native.pixels.length + input.data.length;
  await assert.rejects(colorspace([input], options, new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 })),
    { limitName: "maxMemoryBytes" });
  const scratch = bytes + 128;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes * 2 + scratch });
  const outputs = await colorspace([input, input], options, budget);
  assert.equal(budget.getStats().peakMemoryBytes, bytes * 2 + scratch);
  assert.equal(budget.getStats().currentMemoryBytes, bytes * 2);
  for (const output of outputs) {
    assert.equal(output.ptsSeconds, input.ptsSeconds);
    assert.equal(output.durationSeconds, input.durationSeconds);
    assert.equal(output.native!.rgba, output.data);
    assert.equal(output.native!.colorspace, 6);
    assert.equal(output.native!.fullRange, 0);
    assert.notEqual(output.native!.pixels, input.native.pixels);
    assert.deepEqual(output.native!.pixels, input.native.pixels);
  }
  assert.notEqual(outputs[0]!.native!.pixels, outputs[1]!.native!.pixels);
  assert.equal(input.native.colorspace, 1);
});

it("checks CPU limits during colorspace conversion", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker();
  const reason = new Error("colorspace CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) throw reason; };
  await assert.rejects(colorspace([input], options, budget), error => error === reason);
  assert.equal(checks, 3);
  assert.ok(input.native.pixels.every(value => value === 128));
});

it("yields for cancellation within a colorspace frame", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop colorspace");
  let checks = 0;
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { if (++checks === 3) timer = setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(colorspace([frame()], options, budget, controller.signal), error => error === reason);
  } finally { clearImmediate(timer); }
});

it("honors pre-aborted colorspace calls before memory allocation", async () => {
  const controller = new AbortController();
  const reason = new Error("already stopped");
  controller.abort(reason);
  const budget = new MediaBudgetTracker();
  await assert.rejects(colorspace([frame()], options, budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("rejects unsupported colorspace operations instead of silently retaining samples", async () => {
  for (const invalid of ["space=unknown", "ispace=unknown", "range=pc", "primaries=bt2020", "trc=unknown",
    "format=yuv420p", "fast=2", "unknown=1"]) {
    await assert.rejects(colorspace([frame(8, 6)], `${options}:${invalid}`, new MediaBudgetTracker()), /colorspace:/);
  }
  const input = frame(8, 6);
  input.native.rgba = new Uint8Array(input.data.length);
  await assert.rejects(colorspace([input], options, new MediaBudgetTracker()), /retained 8-bit YUV444P/);
  input.native.rgba = input.data;
  input.native.format = 0;
  await assert.rejects(colorspace([input], options, new MediaBudgetTracker()), /retained 8-bit YUV444P/);
});

it("releases failed matrix reservations without releasing caller-owned memory", async () => {
  for (const maxMemoryBytes of [200 + 335, 200 + 336 + 464 - 1, 200 + 672 + 464 - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(200);
    const input = frame(8, 6);
    await assert.rejects(colorspace([input, input], options, budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});
