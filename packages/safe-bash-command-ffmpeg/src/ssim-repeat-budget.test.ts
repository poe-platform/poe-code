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

it("reuses the final reference without copying decoded frames or growing scratch space", async () => {
  const main = frames(4), reference = frames(2);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 88 });
  assert.equal(await ssim(main, reference, "eof_action=repeat", budget, async () => assert.fail()), main);
  assert.equal(reference.length, 2);
  assert.equal(reference[1]!.ptsSeconds, 0.25);
  assert.equal(budget.getStats().peakMemoryBytes, 88);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("keeps shortest precedence and rejects a missing reference", async () => {
  const main = frames(4), reference = frames(2);
  for (const argument of ["shortest=1:eof_action=repeat", "eof_action=repeat:shortest=1"]) {
    const output = await ssim(main, reference, argument, new MediaBudgetTracker(), async () => assert.fail());
    assert.deepEqual(output, main.slice(0, 2));
  }
  await assert.rejects(ssim(main, [], "eof_action=repeat", new MediaBudgetTracker(), async () => assert.fail()),
    /matching frame counts/);
});

it("bounds repeated statistics and releases reservations when repetition is interrupted", async () => {
  const main = frames(4), reference = frames(2);
  for (const limits of [{ maxMemoryBytes: 2072 }, { maxOutputBytes: 120 }, {}]) {
    const budget = new MediaBudgetTracker(limits);
    const reason = new Error("stop repeated comparison");
    let checks = 0;
    if (Object.keys(limits).length === 0) budget.checkCpu = () => { if (++checks === 9) throw reason; };
    await assert.rejects(ssim(main, reference, "f=/stats:eof_action=repeat", budget,
      async () => assert.fail("failed comparisons must not write statistics")), error =>
      Object.keys(limits).length ? error instanceof Error && error.message.includes(Object.keys(limits)[0]!) : error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("honors cancellation while comparing a repeated reference", async () => {
  const controller = new AbortController(), reason = new Error("cancel repeated reference");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 9) controller.abort(reason); };
  await assert.rejects(ssim(frames(4), frames(2), "f=/stats:eof_action=repeat", budget,
    async () => assert.fail("cancelled comparison must not write statistics"), controller.signal), error => error === reason);
  assert.equal(checks, 9);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
