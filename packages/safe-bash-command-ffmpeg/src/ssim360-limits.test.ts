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
    await assert.rejects(ssim360([main], [reference], "", new MediaBudgetTracker(), async () => {}),
      error => error instanceof Error && error.message.includes(message));
  }
});

it("retains frame buffers and timing without allocating output or scratch buffers", async () => {
  const main = [frame()];
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  assert.equal(await ssim360(main, [frame()], "", budget, async () => {}), main);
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
    await assert.rejects(ssim360([main], [main], "", budget, async () => {}, controller.signal), error => error === reason);
    assert.equal(checks, 3);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

function tapeFrame(width = 64, height = 32) {
  const input = frame(width, height);
  return { ...input, native: { ...input.native, format: 5,
    pixels: Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256) } };
}

it("admits tape scratch and report storage and releases both on failure", async () => {
  const input = tapeFrame();
  for (const limits of [
    { maxMemoryBytes: 524383 }, // Reject scratch before allocating its histogram.
    { maxMemoryBytes: 525407 }, // Scratch fits; the report reservation does not.
    { maxOutputBytes: 1 }
  ]) {
    const budget = new MediaBudgetTracker(limits);
    let writes = 0;
    await assert.rejects(ssim360([input], [input], "use_tape=1:f=stats", budget,
      async () => { writes++; }), /maxMemoryBytes|maxOutputBytes/);
    assert.equal(writes, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker();
  const reason = new Error("report failed");
  await assert.rejects(ssim360([input], [input], "use_tape=1:f=stats", budget,
    async () => { throw reason; }), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("keeps tape scratch bounded across dimensions and preserves identical constant frames", async () => {
  for (const width of [64, 128]) {
    const input = tapeFrame(width, width / 2);
    input.native.pixels.fill(37);
    const main = [input, input];
    const budget = new MediaBudgetTracker();
    let report = "";
    assert.equal(await ssim360(main, main, "use_tape=1:stats_file=stats", budget,
      async (file, text) => { assert.equal(file, "stats"); report = text; }), main);
    assert.equal(report, [1, 2].map(n => `n:${n} Y:1.000000 U:1.000000 V:1.000000 All:1.000000 (inf)\n`).join(""));
    assert.equal(budget.getStats().peakMemoryBytes, 524384 + 2048);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("meters tape samples incrementally and releases scratch on CPU failure or cancellation", async () => {
  for (const cancel of [false, true]) {
    const input = tapeFrame(128, 64);
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop tape samples");
    let checks = 0, writes = 0;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(ssim360([input], [input], "use_tape=1:f=stats", budget,
      async () => { writes++; }, controller.signal), error => error === reason);
    assert.equal(checks, 3);
    assert.equal(writes, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
