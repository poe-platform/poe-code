import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { ssim360 } from "./ssim360.js";

function frame(width = 128, height = 64) {
  const pixels = Uint8Array.from({ length: width * height }, (_, i) => i % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
}

it("rejects mismatched timing, dimensions, and unsupported native formats", async () => {
  const main = frame();
  for (const [reference, message] of [
    [frame(64, 32), "matching dimensions"],
    [{ ...main, ptsSeconds: 0.25 }, "matching timestamps"],
    [{ ...main, durationSeconds: 0.5 }, "matching timestamps"],
    [{ ...main, native: { ...main.native, format: 2 } }, "8-bit grayscale"],
    [{ ...main, native: { ...main.native, rgba: new Uint8Array(0) } }, "8-bit grayscale"]
  ] as const) {
    await assert.rejects(ssim360([main], [reference], "", new MediaBudgetTracker()),
      error => error instanceof Error && error.message.includes(message));
  }
});

it("retains frame buffers and timing without allocating output or scratch buffers", async () => {
  const main = [frame()];
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  assert.equal(await ssim360(main, [frame()], "", budget), main);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("honors CPU limits and cancellation within a frame", async () => {
  for (const cancel of [false, true]) {
    const main = frame();
    const reason = new Error("stop ssim360");
    const controller = new AbortController();
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(ssim360([main], [main], "", budget, controller.signal), error => error === reason);
    assert.equal(checks, 3);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
