import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeWav } from "@poe-code/audio-ast";
import { MediaBudgetTracker, parseWav } from "@poe-code/mp4-ast";
import { afirSteps } from "./audio-afir.js";

function track(length: number, sampleRate = 8000, frameSize = 32) {
  const result = parseWav(encodeWav({ sampleRate,
    channels: [Float64Array.from({ length }, (_, i) => i === 0 ? 0.5 : 0)] })).tracks[0]!;
  return { ...result, samples: Array.from({ length: Math.ceil(length / frameSize) }, (_, i) => ({
    ...result.samples[0]!, pts: i * frameSize, dts: i * frameSize,
    duration: Math.min(frameSize, length - i * frameSize)
  })) };
}

for (const [sampleRate, limit] of [[8000, 800], [11025, 1102], [16000, 1600]] as const) {
  for (const excess of [0, 1]) test(`maxir ${excess ? "rejects" : "admits"} ${limit + excess} taps at ${sampleRate} Hz`, () => {
    const budget = new MediaBudgetTracker();
    const input = track(2, sampleRate);
    const steps = afirSteps(input, track(limit + excess, sampleRate), "afir=irnorm=-1:maxir=0.1", budget);
    const run = () => {
      let step = steps.next();
      while (!step.done) step = steps.next();
      return step.value;
    };
    if (excess) {
      assert.throws(run, { message: `afir: Too big number of coefficients: ${limit + 1} > ${limit}.` });
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    } else {
      const output = run();
      assert.deepEqual([...output.decodedAudio!.channelData[0]!], [0.25, 0]);
      assert.equal(budget.getStats().currentMemoryBytes, output.decodedAudio!.channelData[0]!.byteLength);
    }
  });
}

test("rejects the first excess frame before allocating any convolution output", () => {
  const budget = new MediaBudgetTracker();
  const input = track(10000);
  const steps = afirSteps(input, track(900), "afir=irnorm=-1:maxir=0.1", budget);
  assert.throws(() => { while (!steps.next().done) { /* Drain admission. */ } },
    { message: "afir: Too big number of coefficients: 832 > 800." });
  assert.ok(budget.getStats().peakMemoryBytes < 10000 * 4);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

test("checks decoded responses without packet metadata", () => {
  const response = { ...track(900), samples: [] };
  const budget = new MediaBudgetTracker();
  const steps = afirSteps(track(2), response, "afir=maxir=0.1", budget);
  assert.throws(() => { while (!steps.next().done) { /* Drain admission. */ } },
    { message: "afir: Too big number of coefficients: 900 > 800." });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const maxMemoryBytes of [0, 1500]) test(`maxir does not replace the ${maxMemoryBytes}-byte memory budget`, () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes });
  const steps = afirSteps(track(257), track(900), "afir=irnorm=-1:maxir=0.2:precision=double", budget);
  assert.throws(() => { while (!steps.next().done) { /* Drain work. */ } }, /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

test("maxir does not replace the CPU budget", () => {
  const budget = new MediaBudgetTracker({ maxCpuMs: -1 });
  const steps = afirSteps(track(257), track(900), "afir=maxir=0.2", budget);
  assert.throws(() => { while (!steps.next().done) { /* Drain work. */ } }, /maxCpuMs/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

test("releases owned state when stopped at every admission and convolution checkpoint", () => {
  const input = track(257), response = track(900);
  let checkpoints = Infinity;
  for (let stop = 1; stop <= checkpoints; stop++) {
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(123);
    const steps = afirSteps(input, response, "afir=maxir=0.2:precision=double", budget);
    for (let count = 1; count <= stop; count++) {
      const step = steps.next();
      if (step.done) {
        checkpoints = count - 1;
        budget.releaseMemory(step.value.decodedAudio!.channelData[0]!.byteLength);
        break;
      }
    }
    steps.return(undefined as never);
    assert.equal(budget.getStats().currentMemoryBytes, 123, `checkpoint ${stop}`);
  }
  assert.ok(checkpoints > 32, "must yield during coefficient admission and convolution");
});
