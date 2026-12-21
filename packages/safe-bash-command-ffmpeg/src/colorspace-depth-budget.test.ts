import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { colorspace } from "./colorspace.js";

const options = "ispace=bt709:space=bt709:irange=tv:range=tv:iprimaries=bt709:primaries=bt709:itrc=bt709:trc=bt709:fast=0";
function frame(width = 8, height = 6) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, fullRange: 0, colorspace: 5 } };
}

for (const depth of [10, 12]) {
  const argument = `${options}:format=yuv444p${depth}`;
  it(`retains full ${depth}-bit samples, timing and charged buffers without mutating input`, async () => {
    const source = frame(), before = source.native.pixels.slice(), budget = new MediaBudgetTracker();
    const outputs = await colorspace([source, source], argument, budget);
    for (const output of outputs) {
      assert.equal(output.ptsSeconds, source.ptsSeconds);
      assert.equal(output.durationSeconds, source.durationSeconds);
      assert.equal(output.native!.format, depth === 10 ? 68 : 131);
      assert.equal(output.native!.rgba, output.data);
      assert.equal(output.native!.pixels.length, 8 * 6 * 6);
      const samples = new DataView(output.native!.pixels.buffer, output.native!.pixels.byteOffset);
      for (let i = 0; i < before.length; i++) assert.equal(samples.getUint16(i * 2, true), before[i]! << (depth - 8));
    }
    assert.deepEqual(source.native.pixels, before);
    assert.deepEqual(source.data, new Uint8Array(source.data.length));
    assert.equal(budget.getStats().currentMemoryBytes, 2 * 8 * 6 * 10);
  });

  it(`admits ${depth}-bit retained and conversion buffers before allocating`, async () => {
    for (const maxMemoryBytes of [201, 200 + 480, 200 + 480 + 608 - 1]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes });
      budget.allocateMemory(200);
      await assert.rejects(colorspace([frame(), frame()], argument, budget), /maxMemoryBytes/);
      assert.equal(budget.getStats().currentMemoryBytes, 200);
    }
  });

  it(`checks CPU and cancellation within ${depth}-bit planes and releases failed reservations`, async () => {
    for (const cancel of [false, true]) {
      const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop colorspace");
      budget.allocateMemory(200);
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === 4) {
          if (cancel) setImmediate(() => controller.abort(reason));
          else throw reason;
        }
      };
      await assert.rejects(colorspace([frame(128, 128)], argument, budget, controller.signal), error => error === reason);
      assert.ok(checks < 12);
      assert.equal(budget.getStats().currentMemoryBytes, 200);
    }
  });
}
