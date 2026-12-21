import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { corr } from "./corr.js";

function frames(rate: number, count = 4) {
  return Array.from({ length: count }, (_, index) => {
    const data = new Uint8Array(8 * 8 * 4);
    return { width: 8, height: 8, data, ptsSeconds: index / rate, durationSeconds: 1 / rate, keyframe: true,
      native: { pixels: Uint8Array.from({ length: 8 * 8 * 3 }, (_, offset) => index % 2 ? 255 - offset : offset), rgba: data,
        width: 8, height: 8, format: 5, colorspace: 0, fullRange: 0 } };
  });
}

it("uses preceding or nearest timestamps, retains earlier ties, and shares repeated pixels", async () => {
  for (const [argument, scores] of [
    ["", [1, -1, -1, -1, 1]],
    ["ts_sync_mode=default", [1, -1, -1, -1, 1]],
    ["ts_sync_mode=nearest", [1, 1, -1, -1, 1]]
  ] as const) {
    const main = frames(4), reference = frames(3), budget = new MediaBudgetTracker({ maxMemoryBytes: 5120 });
    const output = await corr(main, reference, argument, budget);
    assert.deepEqual(output.map(frame => frame.filterMetadata!["lavfi.corr.corr_avg"]), scores.map(value => value.toFixed(6)));
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
    assert.deepEqual(output.map(frame => frame.durationSeconds), Array(5).fill(0.25));
    for (const [index, frame] of output.entries()) {
      assert.equal(frame.data, main[Math.min(index, 3)]!.data);
      assert.equal(frame.native, main[Math.min(index, 3)]!.native);
    }
    assert.equal(main.length, 4);
    assert.deepEqual(main.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75]);
    assert.deepEqual(reference.map(frame => frame.ptsSeconds), [0, 1 / 3, 2 / 3, 1]);
    assert.equal(budget.getStats().currentMemoryBytes, 5120);
  }
});

it("applies EOF policies to timestamps at different rates", async () => {
  for (const argument of ["shortest=1", "eof_action=endall"]) {
    const main = frames(4), reference = frames(2, 2);
    const output = await corr(main, reference, argument, new MediaBudgetTracker());
    assert.equal(output.length, 3);
    assert.ok(output[2]!.filterMetadata);
  }
});

it("bounds repeated frame count and metadata storage, releasing failed reservations", async () => {
  for (const limits of [{ maxMemoryBytes: 4096 }, { maxFrames: 0 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(corr(frames(4), frames(3), "", budget),
      error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU and cancellation while scanning reference timestamps", async () => {
  for (const cancel of [false, true]) {
    const main = [{ ...frames(1)[0]!, ptsSeconds: 100 }], reference = frames(100, 5000);
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop corr scan");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 2) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(corr(main, reference, "", budget, controller.signal), error => error === reason);
    assert.equal(checks, 2);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unknown timestamp modes before allocating output", async () => {
  const budget = new MediaBudgetTracker();
  await assert.rejects(corr(frames(4), frames(3), "ts_sync_mode=unknown", budget), /ts_sync_mode/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
