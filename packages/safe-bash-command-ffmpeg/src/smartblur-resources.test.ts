import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { smartblur } from "./smartblur.js";

function frame(width = 48, height = 48) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, colorspace: 5, fullRange: 0 } };
}
it("checks cancellation between frames even when luma and chroma are disabled", async () => {
  const controller = new AbortController();
  const budget = new MediaBudgetTracker();
  const reason = new Error("stop smartblur");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 1) controller.abort(reason); };
  await assert.rejects(smartblur([frame(), frame()], "ls=0", "yuv444p", budget, controller.signal), error => error === reason);
  assert.equal(checks, 1);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
