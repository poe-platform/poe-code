import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { expressionSourceSteps } from "./aevalsrc.js";

it("yields inside a large source packet and releases buffers when cancelled", () => {
  const budget = new MediaBudgetTracker();
  const steps = expressionSourceSteps("sin(2*PI*440*t):s=8000:d=1:n=2147483647", budget);
  while (budget.getStats().currentMemoryBytes === 0) assert.equal(steps.next().done, false);
  assert.equal(steps.next().done, false);
  assert.equal(steps.next().done, false);
  steps.return(undefined!);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU limits during generation and releases source reservations", () => {
  const limits = { maxCpuMs: Infinity };
  const budget = new MediaBudgetTracker(limits);
  const steps = expressionSourceSteps("0.25:s=8000:d=1:n=2147483647", budget);
  while (budget.getStats().currentMemoryBytes === 0) assert.equal(steps.next().done, false);
  limits.maxCpuMs = -1;
  assert.throws(() => steps.next(), /maxCpuMs/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects source buffers before allocation and releases the rejected charge", t => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  const allocate = t.mock.method(globalThis, "Float64Array", new Proxy(Float64Array, {
    construct() { throw new Error("unexpected allocation"); }
  }));
  const steps = expressionSourceSteps("0.25:s=8000:d=1", budget);
  assert.throws(() => { while (!steps.next().done) { /* Advance options. */ } }, /maxMemoryBytes/);
  assert.equal(allocate.mock.callCount(), 0);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("keeps exact stereo packet timing and releases expression scratch after success", () => {
  const budget = new MediaBudgetTracker();
  const steps = expressionSourceSteps("n/s|-n/s:s=8000:d=0.016:n=37", budget);
  let step = steps.next();
  while (!step.done) step = steps.next();
  const track = step.value.tracks[0]!;
  assert.equal(track.decodedAudio!.channelMask, 3);
  assert.deepEqual(track.samples.map(sample => [sample.pts, sample.duration]), [[0, 37], [37, 37], [74, 37], [111, 17]]);
  for (const sample of track.samples) {
    const view = new DataView(sample.data.buffer, sample.data.byteOffset, sample.data.byteLength);
    for (let i = 0; i < sample.duration; i++) {
      assert.equal(view.getFloat64(i * 16, true), (sample.pts + i) / 8000);
      assert.equal(view.getFloat64(i * 16 + 8, true), -(sample.pts + i) / 8000);
    }
  }
  assert.equal(budget.getStats().currentMemoryBytes, 128 * 2 * 16 + 4 * 96);
});

it("releases random state and source buffers after an expression error", () => {
  const budget = new MediaBudgetTracker();
  const steps = expressionSourceSteps("random(0)|missing(0):s=8000:d=0.016", budget);
  assert.throws(() => { while (!steps.next().done) { /* Advance options. */ } }, /aevalsrc:/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
