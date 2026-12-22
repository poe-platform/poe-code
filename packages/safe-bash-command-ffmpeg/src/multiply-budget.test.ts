import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { multiply } from "./multiply.js";

function frame(width = 128, height = 128) {
  const pixels = new Uint8Array(width * height * 12);
  const view = new DataView(pixels.buffer);
  for (let offset = 0; offset < pixels.length; offset += 4) view.setFloat32(offset, 0.5, true);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 175, colorspace: 5, fullRange: 1 } };
}

it("keeps float precision, copies disabled reference planes and preserves timing", async () => {
  const main = frame(4, 1), reference = frame(4, 1);
  const source = new DataView(main.native.pixels.buffer), other = new DataView(reference.native.pixels.buffer);
  source.setFloat32(0, 0.1234567, true);
  other.setFloat32(0, 0.7654321, true);
  other.setUint32(16, 0x80000000, true); // Keep disabled negative zero bit-for-bit.
  const original = main.native.pixels.slice();
  const [output] = await multiply([main], [reference], "0.5:0.25:1", new MediaBudgetTracker());
  const result = new DataView(output!.native!.pixels.buffer);
  assert.equal(result.getFloat32(0, true), Math.fround(Math.fround(source.getFloat32(0, true) *
    Math.fround(other.getFloat32(0, true) + 0.25)) * 0.5));
  assert.deepEqual(output!.native!.pixels.subarray(16), reference.native.pixels.subarray(16));
  assert.deepEqual(main.native.pixels, original);
  assert.equal(output!.ptsSeconds, main.ptsSeconds);
  assert.equal(output!.durationSeconds, main.durationSeconds);
  assert.equal(output!.native!.rgba, output!.data);
  assert.deepEqual(output!.data, scaleVideoPicture(output!, main.width, main.height));
});

it("uses the default offset, scale and all planes", async () => {
  const input = frame(1, 1);
  const [output] = await multiply([input], [input], "", new MediaBudgetTracker());
  assert.deepEqual(output!.native!.pixels, input.native.pixels);
});

it("reserves every retained output and bounded preview scratch before allocation", async () => {
  const input = frame(), retained = 128 * 128 * 16, scratch = 4096 * 32 + 128;
  const peak = 2 * retained + scratch;
  for (const maxMemoryBytes of [retained - 1, retained + scratch - 1, peak - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(multiply([input, input], [input, input], "", budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
  const output = await multiply([input, input], [input, input], "", budget);
  assert.equal(budget.getStats().peakMemoryBytes, peak);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * retained);
  assert.equal(budget.getStats().decodedFrames, 2);
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
});

it("checks frame and pixel limits before allocating", async () => {
  const input = frame();
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(multiply([input], [input], "", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

it("checks every plane and releases output and scratch after CPU or cancellation failures", async () => {
  const input = frame();
  for (const planes of [0, 7]) for (const stop of [3, 8, 12, 15, 22, 30]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop multiply");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === stop) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(multiply([input, input], [input, input], `planes=${planes}`, budget, controller.signal),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("yields for cancellation inside a large frame", async () => {
  const input = frame(512, 512), budget = new MediaBudgetTracker(), controller = new AbortController();
  const reason = new Error("cancel multiply");
  let checks = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  budget.checkCpu = () => { if (++checks === 3) timer = setTimeout(() => controller.abort(reason), 0); };
  try {
    await assert.rejects(multiply([input], [input], "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearTimeout(timer); }
});

it("rejects invalid options and mismatched or stale native inputs before allocating", async () => {
  const input = frame(4, 4);
  for (const option of ["scale=", "scale=-1", "scale=10", "scale=NaN", "offset=-2", "offset=2", "offset=Infinity",
    "planes=1.5", "planes=16", "planes=-1", "unknown=1"]) {
    await assert.rejects(multiply([input], [input], option, new MediaBudgetTracker()), /multiply:/);
  }
  for (const other of [[], [frame(2, 8)], [{ ...input, ptsSeconds: 2 }], [{ ...input, durationSeconds: 2 }],
    [{ ...input, data: input.data.slice() }], [{ ...input, native: { ...input.native, format: 5 } }],
    [{ ...input, native: { ...input.native, pixels: input.native.pixels.subarray(4) } }]]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(multiply([input], other, "", budget), /multiply:/);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});
