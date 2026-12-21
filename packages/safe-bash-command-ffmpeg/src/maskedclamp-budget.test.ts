import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { maskedclamp } from "./maskedclamp.js";

function frame(width = 128, height = 128, format = 5, value = 100) {
  const pixels = new Uint8Array(width * height * (format === 5 ? 3 : 1)).fill(value);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 0, fullRange: 1 } };
}

it("clamps signed bounds without wrapping and preserves unselected planes and timing", async () => {
  const main = frame(4, 1), dark = frame(4, 1), bright = frame(4, 1);
  main.native.pixels.set([0, 10, 100, 255, 0, 10, 100, 255, 0, 10, 100, 255]);
  dark.native.pixels.set([10, 50, 100, 200, 10, 50, 100, 200, 10, 50, 100, 200]);
  bright.native.pixels.set([20, 60, 150, 250, 20, 60, 150, 250, 20, 60, 150, 250]);
  const original = main.native.pixels.slice();
  const [output] = await maskedclamp([main], [dark], [bright], "27:27:5", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [0, 23, 100, 255, 0, 10, 100, 255, 0, 23, 100, 255]);
  assert.deepEqual(main.native.pixels, original);
  assert.equal(output!.ptsSeconds, main.ptsSeconds);
  assert.equal(output!.durationSeconds, main.durationSeconds);
  assert.equal(output!.native!.rgba, output!.data);
  assert.deepEqual(output!.data, scaleVideoPicture(output!, main.width, main.height));
});

it("clamps default grayscale bounds and copies alpha", async () => {
  const main = frame(2, 1, 8, 0), dark = frame(2, 1, 8, 30), bright = frame(2, 1, 8, 210);
  main.native.pixels[1] = 255;
  const [output] = await maskedclamp([main], [dark], [bright], "", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [30, 210]);
  assert.deepEqual([...output!.data], [30, 30, 30, 255, 210, 210, 210, 255]);
});

for (const format of [5, 8]) it(`reserves outputs and bounded conversion scratch (${format})`, async () => {
  const input = frame(128, 128, format);
  const retained = input.data.length + input.native.pixels.length;
  const scratch = format === 5 ? 4096 * 14 + 128 : 0;
  const peak = 2 * retained + scratch;
  for (const maxMemoryBytes of [retained - 1, peak - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(maskedclamp([input, input], [input, input], [input, input], "", budget),
      { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
  const output = await maskedclamp([input, input], [input, input], [input, input], "", budget);
  assert.equal(budget.getStats().peakMemoryBytes, peak);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * retained);
  assert.equal(budget.getStats().decodedFrames, 2);
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
});

it("charges frame and pixel work before allocating", async () => {
  const input = frame();
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(maskedclamp([input], [input], [input], "", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

it("releases outputs and scratch when CPU limits or cancellation interrupt work", async () => {
  const input = frame();
  for (const stop of [3, 8, 15, 22]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop maskedclamp");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === stop) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(maskedclamp([input, input], [input, input], [input, input], "", budget, controller.signal),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("yields for cancellation during a large frame", async () => {
  const input = frame(512, 512), budget = new MediaBudgetTracker(), controller = new AbortController();
  const reason = new Error("cancel maskedclamp");
  let checks = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  budget.checkCpu = () => { if (++checks === 3) timer = setTimeout(() => controller.abort(reason), 0); };
  try {
    await assert.rejects(maskedclamp([input], [input], [input], "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearTimeout(timer); }
});

it("rejects invalid options and mismatched inputs", async () => {
  const input = frame(4, 4);
  for (const option of ["undershoot=", "undershoot=-1", "undershoot=256", "overshoot=NaN", "overshoot=256",
    "planes=1.5", "planes=16", "unknown=1"]) {
    await assert.rejects(maskedclamp([input], [input], [input], option, new MediaBudgetTracker()), /maskedclamp:/);
  }
  for (const other of [[], [frame(2, 8)], [frame(4, 4, 8)], [{ ...input, ptsSeconds: 2 }],
    [{ ...input, durationSeconds: 1 }], [{ ...input, native: { ...input.native, rgba: new Uint8Array(64) } }],
    [{ ...input, native: { ...input.native, pixels: new Uint8Array(1) } }]]) {
    for (const inputs of [[[input], other, [input]], [[input], [input], other]]) {
      const budget = new MediaBudgetTracker();
      await assert.rejects(maskedclamp(inputs[0]!, inputs[1]!, inputs[2]!, "", budget), /maskedclamp:/);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  }
});
