import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { ssim } from "./ssim.js";

function frames(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const data = new Uint8Array(8 * 8 * 4);
    return { width: 8, height: 8, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
      native: { pixels: new Uint8Array(8 * 8 * 3), rgba: data, width: 8, height: 8, format: 5, colorspace: 0, fullRange: 0 } };
  });
}

it("passes unmatched main frames without copies or stale statistics, including an empty reference", async () => {
  const main = frames(4);
  for (const argument of ["eof_action=pass", "repeatlast=0", "eof_action=repeat:repeatlast=0", "repeatlast=1:eof_action=pass"]) {
    for (const count of [0, 2, 6]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes: 24 + Math.min(count, 4) * 1024 });
      let stats = "";
      assert.equal(await ssim(main, frames(count), `f=/stats:${argument}`, budget, async (_file, text) => { stats = text; }), main);
      assert.equal(stats, Array.from({ length: Math.min(count, 4) }, (_, i) =>
        `n:${i + 1} Y:1.000000 U:1.000000 V:1.000000 All:1.000000 (inf)\n`).join(""));
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  }
});

it("honors CPU limits and cancellation while passing frames after reference EOF", async () => {
  for (const cancel of [false, true]) {
    const controller = new AbortController(), reason = new Error("stop passthrough");
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 9) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(ssim(frames(4), frames(2), "f=/stats:eof_action=pass", budget,
      async () => assert.fail("interrupted passthrough must not write statistics"), controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects invalid repeatlast values before writing a report", async () => {
  await assert.rejects(ssim(frames(1), frames(1), "f=/stats:repeatlast=2", new MediaBudgetTracker(),
    async () => assert.fail()), /invalid repeatlast/);
});
