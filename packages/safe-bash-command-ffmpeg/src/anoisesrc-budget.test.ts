import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { noiseSourceSteps } from "./anoisesrc.js";

it("yields within a large noise packet and releases buffers when closed", () => {
  const budget = new MediaBudgetTracker();
  const steps = noiseSourceSteps("r=8000:d=1:s=314:n=2147483647", budget);
  while (budget.getStats().currentMemoryBytes === 0) assert.equal(steps.next().done, false);
  // Both the first and next 1024-sample batch yield before the 8000-sample packet ends.
  assert.equal(steps.next().done, false);
  assert.equal(steps.next().done, false);
  steps.return(undefined!);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU limits after generation starts and releases retained buffers on failure", () => {
  const limits = { maxCpuMs: Infinity };
  const budget = new MediaBudgetTracker(limits);
  const steps = noiseSourceSteps("r=8000:d=1:s=314", budget);
  while (budget.getStats().currentMemoryBytes === 0) assert.equal(steps.next().done, false);
  limits.maxCpuMs = -1;
  assert.throws(() => steps.next(), /maxCpuMs/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases the failed allocation before constructing noise samples", () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  const steps = noiseSourceSteps("r=8000:d=1:s=314", budget);
  assert.throws(() => { while (!steps.next().done) { /* Advance option parsing. */ } }, /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("retains mono doubles with exact packet counts, timestamps and sample order", () => {
  const budget = new MediaBudgetTracker();
  const steps = noiseSourceSteps("r=8000:d=0.016:a=0.25:s=314:n=37", budget);
  let step = steps.next();
  while (!step.done) step = steps.next();
  const track = step.value.tracks[0]!;
  assert.equal(track.decodedAudio!.channels, 1);
  assert.equal(track.decodedAudio!.channelMask, 4);
  assert.equal(track.decodedAudio!.channelData[0]!.length, 128);
  assert.deepEqual(track.samples.map(sample => [sample.pts, sample.duration]), [[0, 37], [37, 37], [74, 37], [111, 17]]);
  for (const sample of track.samples) {
    const view = new DataView(sample.data.buffer, sample.data.byteOffset, sample.data.byteLength);
    for (let i = 0; i < sample.duration; i++) {
      assert.equal(view.getFloat64(i * 8, true), track.decodedAudio!.channelData[0]![sample.pts + i]);
    }
  }
  assert.equal(budget.getStats().currentMemoryBytes, 128 * 16 + 4 * 96);
  assert.equal(budget.getStats().peakMemoryBytes, 128 * 16 + 4 * 96 + 344);
});

for (const density of [0, 1]) {
  it(`respects velvet density ${density}`, () => {
    const steps = noiseSourceSteps(`r=8000:d=0.016:a=0.25:s=314:c=velvet:density=${density}`, new MediaBudgetTracker());
    let step = steps.next();
    while (!step.done) step = steps.next();
    for (const value of step.value.tracks[0]!.decodedAudio!.channelData[0]!) {
      assert.equal(Math.abs(value), density * 0.25);
    }
  });
}
