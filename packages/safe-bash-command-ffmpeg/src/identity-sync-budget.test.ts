import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { identity } from "./identity.js";

function frames(rate: number, count = 4) {
  return Array.from({ length: count }, (_, index) => {
    const data = new Uint8Array(8 * 8 * 4);
    return { width: 8, height: 8, data, ptsSeconds: index / rate, durationSeconds: 1 / rate, keyframe: true,
      native: { pixels: new Uint8Array(8 * 8 * 3).fill(index), rgba: data,
        width: 8, height: 8, format: 5, colorspace: 0, fullRange: 0 } };
  });
}

it("uses preceding or nearest timestamps, retains earlier ties, and shares repeated pixels", async () => {
  for (const [argument, identical] of [
    ["", [true, false, false, false, true]],
    ["ts_sync_mode=default", [true, false, false, false, true]],
    ["ts_sync_mode=nearest", [true, true, false, false, true]]
  ] as const) {
    const main = frames(4), reference = frames(3), budget = new MediaBudgetTracker({ maxMemoryBytes: 5120 });
    const output = await identity(main, reference, argument, budget);
    assert.deepEqual(output.map(frame => frame.filterMetadata!["lavfi.identity.identity_avg"] === "1.000000"), identical);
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
  for (const argument of ["shortest=1", "eof_action=endall", "eof_action=pass", "repeatlast=0"]) {
    const main = frames(4), reference = frames(2, 2);
    const output = await identity(main, reference, argument, new MediaBudgetTracker());
    assert.equal(output.length, argument === "shortest=1" || argument === "eof_action=endall" ? 3 : 4);
    assert.ok(output[2]!.filterMetadata);
    if (output.length === 4) assert.equal(output[3], main[3]);
  }
});

it("bounds repeated frame count and metadata storage, releasing failed reservations", async () => {
  for (const limits of [{ maxMemoryBytes: 4096 }, { maxFrames: 0 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(identity(frames(4), frames(3), "", budget),
      error => error instanceof Error && error.message.includes(Object.keys(limits)[0]!));
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks CPU and cancellation while scanning reference timestamps", async () => {
  for (const cancel of [false, true]) {
    const main = [{ ...frames(1)[0]!, ptsSeconds: 100 }], reference = frames(100, 5000);
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop identity scan");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 2) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(identity(main, reference, "", budget, controller.signal), error => error === reason);
    assert.equal(checks, 2);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unknown timestamp modes before allocating output", async () => {
  const budget = new MediaBudgetTracker();
  await assert.rejects(identity(frames(4), frames(3), "ts_sync_mode=unknown", budget), /ts_sync_mode/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
