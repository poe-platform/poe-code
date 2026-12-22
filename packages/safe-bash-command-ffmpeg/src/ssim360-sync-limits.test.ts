import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { ssim360 } from "./ssim360.js";

function frame(value: number, ptsSeconds: number) {
  const width = 64, height = 32, data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds, durationSeconds: 0.25, keyframe: true,
    native: { pixels: new Uint8Array(width * height * 3).fill(value), rgba: data, width, height,
      format: 5, colorspace: 0, fullRange: 0 } };
}

it("keeps the earlier reference at a midpoint and preserves the main frames and timestamps", async () => {
  const main = [frame(10, 1 / 6), frame(20, 0.25)];
  const reference = [frame(10, 0), frame(20, 1 / 3)];
  const budget = new MediaBudgetTracker();
  let stats = "";
  assert.equal(await ssim360(main, reference, "use_tape=1:ts_sync_mode=nearest:f=stats", budget, undefined,
    async (_file, text) => { stats = text; }), main);
  assert.equal(stats, [1, 2].map(n => `n:${n} Y:1.000000 U:1.000000 V:1.000000 All:1.000000 (inf)\n`).join(""));
  assert.deepEqual(main.map(input => input.ptsSeconds), [1 / 6, 0.25]);
  assert.deepEqual(reference.map(input => input.ptsSeconds), [0, 1 / 3]);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects invalid synchronization modes before reading samples or writing reports", async () => {
  for (const mode of ["", "unknown", "-1", "2", "0.5"]) {
    await assert.rejects(ssim360([], [], `use_tape=1:ts_sync_mode=${mode}:f=stats`, new MediaBudgetTracker(), undefined,
      async () => assert.fail("invalid mode must not write")), /ts_sync_mode/);
  }
});

it("checks CPU and cancellation incrementally while selecting a reference", async () => {
  for (const cancel of [false, true]) {
    const input = frame(10, 100);
    const reference = Array.from({ length: 5000 }, (_, index) => ({ ...input, ptsSeconds: index / 100 }));
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop timestamp scan");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 2) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(ssim360([input], reference, "use_tape=1:ts_sync_mode=nearest:f=stats", budget, controller.signal,
      async () => assert.fail("interrupted scan must not write")), error => error === reason);
    assert.equal(checks, 2);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("admits synchronized tape scratch and reports before allocation and releases reservations on failure", async () => {
  for (const limits of [{ maxMemoryBytes: 524383 }, { maxMemoryBytes: 525407 }, { maxOutputBytes: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(ssim360([frame(20, 0.25)], [frame(10, 0), frame(20, 1 / 3)],
      "use_tape=1:ts_sync_mode=nearest:f=stats", budget, undefined, async () => assert.fail("failed measurement must not write")),
    /maxMemoryBytes|maxOutputBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
