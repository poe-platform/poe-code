import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { rubberbandAudio } from "./audio-rubberband.js";

it("charges native memory before construction and releases it on rejection", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1024 });
  await assert.rejects(rubberbandAudio([new Float32Array(1025)], 44100, "rubberband", budget),
    { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("bounds expanded output samples", async () => {
  const budget = new MediaBudgetTracker({ maxSamplesPerTrack: 5000 });
  await assert.rejects(rubberbandAudio([new Float32Array(4097)], 8000, "rubberband=tempo=0.5", budget),
    { limitName: "maxSamplesPerTrack" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("retains only output PCM and frames after releasing native and copy buffers", async () => {
  const budget = new MediaBudgetTracker();
  const output = await rubberbandAudio([new Float32Array(4097)], 44100, "rubberband", budget);
  assert.equal(output.channels[0]!.length, 4097);
  assert.equal(budget.getStats().currentMemoryBytes, 4097 * 4 + output.frames.length * 32);
});

it("yields during processing and cancels without retaining native state", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("cancel stretch");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(rubberbandAudio([new Float32Array(32768)], 44100, "rubberband=tempo=0.5", budget, controller.signal),
    error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  assert.ok(checks <= 5, `bounded cancellation: ${checks} checks`);
});

for (const stop of [3, 20, 40]) it(`releases all allocations when CPU budget fails at checkpoint ${stop}`, async () => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  const reason = new Error("CPU exhausted");
  budget.checkCpu = () => { if (++checks === stop) throw reason; };
  await assert.rejects(rubberbandAudio([new Float32Array(8193)], 44100, "rubberband", budget), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
