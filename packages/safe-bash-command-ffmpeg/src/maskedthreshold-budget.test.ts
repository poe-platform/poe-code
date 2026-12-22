import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { maskedthreshold } from "./maskedthreshold.js";

function frame(width = 128, height = 128, format = 5, value = 100) {
  const pixels = new Uint8Array(width * height * (format === 5 ? 3 : 1)).fill(value);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 0, fullRange: 1 } };
}

it("includes both threshold boundaries and copies reference planes outside the mask", async () => {
  const main = frame(6, 1), reference = frame(6, 1);
  const values = [91, 92, 93, 107, 108, 109];
  for (let plane = 0; plane < 3; plane++) main.native.pixels.set(values, plane * 6);
  const original = main.native.pixels.slice();
  const [output] = await maskedthreshold([main], [reference], "8:5:abs", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [100, 92, 93, 107, 108, 100,
    100, 100, 100, 100, 100, 100, 100, 92, 93, 107, 108, 100]);
  assert.deepEqual(main.native.pixels, original);
  assert.equal(output!.ptsSeconds, main.ptsSeconds);
  assert.equal(output!.durationSeconds, main.durationSeconds);
  assert.equal(output!.native!.rgba, output!.data);
  assert.deepEqual(output!.data, scaleVideoPicture(output!, main.width, main.height));
});

it("defaults to an absolute threshold of one for grayscale", async () => {
  const main = frame(4, 1, 8), reference = frame(4, 1, 8);
  main.native.pixels.set([98, 99, 101, 102]);
  const [output] = await maskedthreshold([main], [reference], "", new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [100, 99, 101, 100]);
  assert.deepEqual([...output!.data], [100, 100, 100, 255, 99, 99, 99, 255,
    101, 101, 101, 255, 100, 100, 100, 255]);
});

for (const mode of ["abs", "diff"]) for (const format of [5, 8]) it(`reserves outputs and bounded conversion scratch (${mode}, ${format})`, async () => {
  const input = frame(128, 128, format);
  const retained = input.data.length + input.native.pixels.length;
  const scratch = format === 5 ? 4096 * 14 + 128 : 0;
  const peak = 2 * retained + scratch;
  for (const maxMemoryBytes of [retained - 1, peak - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(maskedthreshold([input, input], [input, input], `mode=${mode}`, budget),
      { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
  const output = await maskedthreshold([input, input], [input, input], `mode=${mode}`, budget);
  assert.equal(budget.getStats().peakMemoryBytes, peak);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * retained);
  assert.equal(budget.getStats().decodedFrames, 2);
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
});

it("charges frame and pixel work before allocating", async () => {
  const input = frame();
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(maskedthreshold([input], [input], "", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

it("releases outputs and scratch when CPU limits or cancellation interrupt work", async () => {
  const input = frame();
  for (const mode of ["abs", "diff"]) for (const planes of [0, 7]) for (const stop of [3, 8, 15, 22]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop maskedthreshold");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === stop) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(maskedthreshold([input, input], [input, input], `planes=${planes}:mode=${mode}`, budget, controller.signal),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("yields for cancellation during a large frame", async () => {
  const input = frame(512, 512), budget = new MediaBudgetTracker(), controller = new AbortController();
  const reason = new Error("cancel maskedthreshold");
  let checks = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  budget.checkCpu = () => { if (++checks === 3) timer = setTimeout(() => controller.abort(reason), 0); };
  try {
    await assert.rejects(maskedthreshold([input], [input], "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  } finally { clearTimeout(timer); }
});

it("rejects invalid options and mismatched inputs", async () => {
  const input = frame(4, 4);
  for (const option of ["threshold=", "threshold=-1", "threshold=65536", "threshold=NaN", "threshold=1.5", "mode=invalid", "mode=2",
    "planes=1.5", "planes=16", "unknown=1"]) {
    await assert.rejects(maskedthreshold([input], [input], option, new MediaBudgetTracker()), /maskedthreshold:/);
  }
  for (const other of [[], [frame(2, 8)], [frame(4, 4, 8)], [{ ...input, ptsSeconds: 2 }],
    [{ ...input, durationSeconds: 1 }], [{ ...input, native: { ...input.native, rgba: new Uint8Array(64) } }],
    [{ ...input, native: { ...input.native, pixels: new Uint8Array(1) } }]]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(maskedthreshold([input], other, "", budget), /maskedthreshold:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

for (const mode of ["diff", "1"]) it(`applies signed differences and saturation with mode=${mode}`, async () => {
  const main = frame(8, 1), reference = frame(8, 1);
  for (let plane = 0; plane < 3; plane++) {
    main.native.pixels.set([91, 92, 93, 108, 109, 255, 0, 0], plane * 8);
    reference.native.pixels.set([100, 100, 100, 100, 100, 0, 7, 8], plane * 8);
  }
  const original = main.native.pixels.slice();
  const [output] = await maskedthreshold([main], [reference], `8:5:${mode}`, new MediaBudgetTracker());
  assert.deepEqual([...output!.native!.pixels], [91, 92, 92, 92, 92, 0, 0, 0,
    100, 100, 100, 100, 100, 0, 7, 8, 91, 92, 92, 92, 92, 0, 0, 0]);
  assert.deepEqual(main.native.pixels, original);
  assert.deepEqual(output!.data, scaleVideoPicture(output!, main.width, main.height));
});
