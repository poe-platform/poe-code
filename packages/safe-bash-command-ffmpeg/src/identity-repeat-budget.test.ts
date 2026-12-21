import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { identity } from "./identity.js";

function frames(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const data = new Uint8Array(8 * 8 * 4);
    return { width: 8, height: 8, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
      native: { pixels: new Uint8Array(8 * 8 * 3).fill(index), rgba: data,
        width: 8, height: 8, format: 5, colorspace: 0, fullRange: 0 } };
  });
}

it("reuses the final identity reference while preserving pixels and recomputing scores", async () => {
  const main = frames(4), reference = frames(2);
  for (const argument of ["", "eof_action=repeat"]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 4096 });
    const output = await identity(main, reference, argument, budget);
    assert.equal(output.length, 4);
    for (const [index, frame] of output.entries()) {
      assert.equal(frame.data, main[index]!.data);
      assert.equal(frame.native, main[index]!.native);
      assert.equal(frame.ptsSeconds, index / 4);
      assert.equal(frame.durationSeconds, 0.25);
      assert.equal(frame.filterMetadata!["lavfi.identity.identity_avg"], index < 2 ? "1.000000" : "0.000000");
    }
    assert.equal(reference.length, 2);
    assert.equal(reference[1]!.ptsSeconds, 0.25);
    assert.equal(budget.getStats().peakMemoryBytes, 4096);
  }
});

it("rejects missing references and unsupported EOF options", async () => {
  const main = frames(4), reference = frames(2);
  for (const argument of ["", "eof_action=repeat"]) {
    await assert.rejects(identity(main, [], argument, new MediaBudgetTracker()), /frame counts/);
  }
  for (const argument of ["eof_action=invalid", "eof_action=repeat:unknown=1"]) {
    await assert.rejects(identity(main, reference, argument, new MediaBudgetTracker()), /options/);
  }
});

it("releases metadata reservations when memory runs out on a repeated comparison", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2048 });
  await assert.rejects(identity(frames(4), frames(2), "eof_action=repeat", budget), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU and cancellation while comparing the repeated reference", async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController(), reason = new Error("stop repeated identity");
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 10) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(identity(frames(4), frames(2), "eof_action=repeat", budget, controller.signal),
      error => error === reason);
    assert.equal(checks, 10);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
