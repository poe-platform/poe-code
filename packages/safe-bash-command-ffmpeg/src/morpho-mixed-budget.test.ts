import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { morpho } from "./morpho.js";

function frames(rate: number, count = 4, structure = false) {
  return Array.from({ length: count }, (_, index) => {
    const width = structure ? 3 : 8, height = width;
    const pixels = Uint8Array.from({ length: width * height }, (_, i) =>
      structure ? ((index % 2 ? Math.floor(i / 3) === 1 : i % 3 === 1) ? 255 : 0) : (i * 17 + index * 53) % 256);
    const data = new Uint8Array(width * height * 4);
    return { width, height, data, ptsSeconds: index / rate, durationSeconds: 1 / rate, keyframe: true,
      native: { width, height, rgba: data, pixels, format: 8, colorspace: 5, fullRange: 0 } };
  });
}

it("preserves timestamps, durations and inputs with nearest midpoint ties selecting the earlier structure", async () => {
  const main = frames(4), reference = frames(3, 4, true);
  const before = [...main, ...reference].map(frame => frame.native.pixels.slice());
  const output = await morpho(main, reference, "ts_sync_mode=nearest", new MediaBudgetTracker());
  assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
  assert.deepEqual(output.map(frame => frame.durationSeconds), Array(5).fill(0.25));
  assert.deepEqual([...main, ...reference].map(frame => frame.native.pixels), before);
  const [tie] = await morpho([{ ...main[0]!, ptsSeconds: 1 / 6 }], reference.slice(0, 2), "ts_sync_mode=nearest", new MediaBudgetTracker());
  const [earlier] = await morpho([main[0]!], [reference[0]!], "", new MediaBudgetTracker());
  assert.deepEqual(tie!.native!.pixels, earlier!.native!.pixels);
});

it("reserves the additional frame and scratch, and releases retained bytes on failure", async () => {
  const caller = 17, retained = 5 * 64 * 5, peak = caller + retained + 72;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
  budget.allocateMemory(caller);
  await morpho(frames(4), frames(3, 4, true), "", budget);
  assert.equal(budget.getStats().peakMemoryBytes, peak);
  assert.equal(budget.getStats().currentMemoryBytes, caller + retained);
  for (const limits of [{ maxMemoryBytes: peak - 1 }, { maxFrames: 4 }, { maxPixelsPerFrame: 63 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(caller);
    await assert.rejects(morpho(frames(4), frames(3, 4, true), "", limited), /maxMemoryBytes|maxFrames|maxPixelsPerFrame/);
    assert.equal(limited.getStats().currentMemoryBytes, caller);
  }
});

it("accounts for repeated frame headers even with all planes disabled", async () => {
  const main = frames(4), budget = new MediaBudgetTracker({ maxMemoryBytes: 136 });
  const output = await morpho(main, frames(3, 4, true), "planes=0", budget);
  assert.equal(output.length, 5);
  assert.equal(output[4]!.data, main[3]!.data);
  assert.equal(output[4]!.ptsSeconds, 1);
  assert.equal(budget.getStats().currentMemoryBytes, 136);
  await assert.rejects(morpho(main, frames(3, 4, true), "planes=0", new MediaBudgetTracker({ maxMemoryBytes: 135 })), /maxMemoryBytes/);
});

it("checks CPU and cancellation while scanning structure timestamps", async () => {
  for (const cancel of [false, true]) {
    const main = [{ ...frames(1)[0]!, ptsSeconds: 100 }], reference = frames(100, 5000, true);
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop structure scan");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks !== 2) return;
      if (cancel) controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(morpho(main, reference, "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects invalid timestamp selection modes", async () => {
  for (const mode of ["unknown", "", "-1", "2", "0.5"]) {
    await assert.rejects(morpho(frames(4), frames(3, 4, true), `ts_sync_mode=${mode}`, new MediaBudgetTracker()), /morpho:/);
  }
});
