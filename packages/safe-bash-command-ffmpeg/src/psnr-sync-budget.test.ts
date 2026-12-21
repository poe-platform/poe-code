import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { psnr } from "./psnr.js";

function frames(rate: number, count = 4) {
  return Array.from({ length: count }, (_, index) => {
    const data = new Uint8Array(4), pixels = new Uint8Array(3).fill(index * 10);
    return { width: 1, height: 1, data, ptsSeconds: index / rate, durationSeconds: 1 / rate, keyframe: true,
      native: { pixels, rgba: data, width: 1, height: 1, format: 5, colorspace: 0, fullRange: 0 } };
  });
}

it("uses the preceding or nearest reference timestamp, keeping the earlier frame at a tie", async () => {
  for (const [mode, errors] of [["default", [0, 100, 100, 100, 0]], ["nearest", [0, 0, 100, 100, 0]]] as const) {
    const main = frames(4), reference = frames(3), budget = new MediaBudgetTracker();
    let stats = "";
    const output = await psnr(main, reference, `f=/stats:ts_sync_mode=${mode}`, budget,
      async (_file, text) => { stats = text; });
    assert.deepEqual(stats.trim().split("\n").map(row => Number(row.split(" ")[1]!.split(":")[1])), errors);
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
    assert.deepEqual(output.map(frame => frame.durationSeconds), [0.25, 0.25, 0.25, 0.25, 0.25]);
    assert.equal(output[4]!.data, main[3]!.data);
    assert.equal(output[4]!.native, main[3]!.native);
    assert.equal(main.length, 4);
    assert.deepEqual(main.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75]);
    assert.deepEqual(reference.map(frame => frame.ptsSeconds), [0, 1 / 3, 2 / 3, 1]);
    assert.equal(budget.getStats().currentMemoryBytes, 4 * 8 + 136);
  }
});

it("applies EOF policies by timestamp instead of frame index", async () => {
  for (const option of ["shortest=1", "eof_action=endall", "eof_action=pass", "repeatlast=0"]) {
    const main = frames(4), reference = frames(2, 2);
    let stats = "";
    const output = await psnr(main, reference, `f=/stats:${option}`, new MediaBudgetTracker(),
      async (_file, text) => { stats = text; });
    assert.equal(stats.trim().split("\n").length, 3);
    assert.equal(output.length, option === "shortest=1" || option === "eof_action=endall" ? 3 : 4);
  }
  for (const option of ["shortest=0", "shortest="]) {
    const main = frames(4), reference = frames(2, 2);
    let stats = "";
    assert.equal(await psnr(main, reference, `f=/stats:${option}`, new MediaBudgetTracker(),
      async (_file, text) => { stats = text; }), main);
    assert.equal(stats.trim().split("\n").length, 4);
  }
});

it("passes frames without measurements before a delayed or empty reference", async () => {
  const main = frames(4);
  for (const reference of [[], [{ ...main[2]!, durationSeconds: 1 }]]) {
    let stats = "";
    assert.equal(await psnr(main, reference, "f=/stats:stats_version=2", new MediaBudgetTracker(),
      async (_file, text) => { stats = text; }), main);
    assert.equal(stats.split("\n").filter(row => row.startsWith("n:")).length, reference.length ? 2 : 0);
    if (reference.length) assert.ok(stats.includes("n:1 mse_avg:0.00"));
    else assert.equal(stats, "");
  }
});

it("bounds additional retained frame headers before allocation and releases reservations on failure", async () => {
  for (const limits of [{ maxMemoryBytes: 24 + 4 * 8 }, { maxFrames: 0 }, {}]) {
    const main = frames(4), reference = frames(3), budget = new MediaBudgetTracker(limits);
    const reason = new Error("sink failed");
    await assert.rejects(psnr(main, reference, "f=/stats", budget, async () => { throw reason; }),
      error => Object.keys(limits).length ? error instanceof Error && error.message.includes(Object.keys(limits)[0]!) : error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.equal(main.length, 4);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 24 + 4 * 8 });
  await assert.rejects(psnr(frames(4), frames(3), "", budget, async () => assert.fail("no report")), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU and cancellation while scanning reference timestamps", async () => {
  for (const cancel of [false, true]) {
    const main = [{ ...frames(1)[0]!, ptsSeconds: 100 }], reference = frames(100, 5000);
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop timestamp scan");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(psnr(main, reference, "f=/stats", budget, async () => assert.fail("interrupted scan"), controller.signal),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
