import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { colorspace } from "./colorspace.js";

const options = "ispace=bt709:space=bt709:iprimaries=bt709:primaries=bt709:itrc=bt709:trc=bt709:irange=tv:range=pc:format=yuv444p:fast=0";

function frame(width = 8, height = 6) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, fullRange: 0, colorspace: 5 } };
}

it("preserves input planes and timing, updates range metadata, and accounts for retained frames", async () => {
  const source = frame(), before = source.native.pixels.slice(), budget = new MediaBudgetTracker();
  const outputs = await colorspace([source, source], options, budget);
  for (const output of outputs) {
    assert.equal(output.ptsSeconds, source.ptsSeconds);
    assert.equal(output.durationSeconds, source.durationSeconds);
    assert.equal(output.native!.fullRange, 1);
    assert.equal(output.native!.colorspace, 1);
    assert.equal(output.colorRange, "pc");
    assert.equal(output.native!.rgba, output.data);
    assert.notEqual(output.native!.pixels, source.native.pixels);
  }
  assert.deepEqual(source.native.pixels, before);
  assert.deepEqual(source.data, new Uint8Array(source.data.length));
  assert.equal(budget.getStats().currentMemoryBytes, 2 * 8 * 6 * 7);
});

it("releases all failed output reservations without releasing existing input memory", async () => {
  for (const maxMemoryBytes of [201, 200 + 8 * 6 * 7]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(200);
    await assert.rejects(colorspace([frame(), frame()], options, budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("checks CPU budgets during plane processing and releases failed output", async () => {
  const budget = new MediaBudgetTracker(), reason = new Error("CPU exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  await assert.rejects(colorspace([frame(128, 128)], options, budget), error => error === reason);
  assert.equal(checks, 4);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("yields for cancellation within a frame and preserves prior reservations", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop colorspace");
  budget.allocateMemory(200);
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(colorspace([frame(128, 128)], options, budget, controller.signal), error => error === reason);
  assert.ok(checks < 12, `cancellation checks: ${checks}`);
  assert.equal(budget.getStats().currentMemoryBytes, 200);
});

it("clips headroom and footroom and rounds chroma around its center", async () => {
  const source = frame(4, 1);
  source.native.pixels.set([0, 16, 235, 255, 0, 16, 128, 240, 255, 128, 240, 16]);
  const [output] = await colorspace([source], options, new MediaBudgetTracker());
  assert.deepEqual(output!.native!.pixels, Uint8Array.from([0, 0, 255, 255, 0, 1, 128, 255, 255, 128, 255, 1]));
});

it("rejects unsupported conversions and stale native samples before allocating", async () => {
  for (const argument of [options.replace("space=bt709", "space=bt2020"), options.replace("irange=tv", "irange=bad"),
    options.replace("format=yuv444p", "format=yuv420p"), `${options}:unknown=1`, options.replace("fast=0", "fast=2")]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(colorspace([frame()], argument, budget), /colorspace:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const source = frame();
  await assert.rejects(colorspace([{ ...source, data: source.data.slice() }], options, new MediaBudgetTracker()), /native/);
});
