import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { selectivecolor } from "./selectivecolor.js";

function frame(width = 8, height = 8) {
  return { width, height, data: new Uint8Array(width * height * 4).fill(128), ptsSeconds: 0, durationSeconds: 1, keyframe: true };
}
const settings = new Uint8Array(84);
settings[1] = 1;
const readSettings = async () => settings;

it("bounds ASV scratch and frame storage before allocation and releases scratch", async () => {
  const input = frame(), budget = new MediaBudgetTracker();
  await selectivecolor([input], "psfile=/cfg.asv", budget, undefined, readSettings);
  assert.equal(budget.getStats().currentMemoryBytes, input.data.length);
  assert.ok(budget.getStats().peakMemoryBytes > input.data.length);
  assert.equal(budget.getStats().decodedFrames, 1);
  for (const limits of [{ maxMemoryBytes: 1 }, { maxMemoryBytes: budget.getStats().peakMemoryBytes - 1 },
    { maxPixelsPerFrame: 63 }, { maxFrames: 0 }]) {
    const limited = new MediaBudgetTracker(limits);
    await assert.rejects(selectivecolor([input], "psfile=/cfg.asv", limited, undefined, readSettings), { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
});

it("checks cancellation after reading settings and within pixel work without retaining output", async () => {
  for (const abortAt of [2, 5]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop selectivecolor");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === abortAt) controller.abort(reason); };
    await assert.rejects(selectivecolor([frame(256, 256)], "psfile=/cfg.asv", budget, controller.signal, readSettings), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("decodes a view's byte offset and skips the reserved CMYK row", async () => {
  const bytes = new Uint8Array(100).fill(255);
  bytes.set(settings, 8);
  bytes.fill(255, 12, 20);
  const input = frame();
  const [output] = await selectivecolor([input], "psfile=/cfg.asv", new MediaBudgetTracker(), undefined, async () => bytes.subarray(8, 92));
  assert.deepEqual(output!.data, input.data);
});

it("rejects inconsistent frame storage before allocating output", async () => {
  const budget = new MediaBudgetTracker();
  await assert.rejects(selectivecolor([{ ...frame(), width: 9 }], "psfile=/cfg.asv", budget, undefined, readSettings), /RGBA frame/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
