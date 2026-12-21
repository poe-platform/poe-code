import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { deblock } from "./deblock.js";

function frame(width = 256, height = 256) {
  const pixels = new Uint8Array(width * height * 3).fill(128);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

for (const filter of ["weak", "strong"]) {
  it(`admits retained planes and RGB output before allocating deblock storage (${filter})`, async () => {
    const input = frame(8, 8);
    const bytes = input.native.pixels.length + input.data.length;
    await assert.rejects(deblock([input], `filter=${filter}:block=4:planes=2`, new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 })),
      { limitName: "maxMemoryBytes" });
    const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
    const [output] = await deblock([input], `filter=${filter}:block=4:planes=2`, budget);
    assert.equal(budget.getStats().peakMemoryBytes, bytes);
    assert.equal(output!.ptsSeconds, input.ptsSeconds);
    assert.equal(output!.durationSeconds, input.durationSeconds);
    assert.equal(output!.native!.rgba, output!.data);
    assert.notEqual(output!.native!.pixels, input.native.pixels);
    assert.ok(input.native.pixels.every(value => value === 128));
  });

  it(`checks CPU while processing block edges (${filter})`, async () => {
    const budget = new MediaBudgetTracker();
    const reason = new Error("deblock CPU budget");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 4) throw reason; };
    await assert.rejects(deblock([frame()], `filter=${filter}:planes=2`, budget), error => error === reason);
    assert.equal(checks, 4);
  });

  it(`yields for cancellation within a deblock frame (${filter})`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop deblock");
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
    try {
      await assert.rejects(deblock([frame()], `filter=${filter}:planes=5`, budget, controller.signal), error => error === reason);
    } finally { clearImmediate(timer); }
  });
}

it("rejects stale or unsupported native planes before filtering", async () => {
  const input = frame(8, 8);
  input.native.rgba = new Uint8Array(input.data.length);
  await assert.rejects(deblock([input], "filter=weak", new MediaBudgetTracker()), /retained 8-bit YUV444P/);
  input.native.rgba = input.data;
  input.native.format = 0;
  await assert.rejects(deblock([input], "filter=weak", new MediaBudgetTracker()), /retained 8-bit YUV444P/);
});

it("does not reserve output for disabled planes or zero weak thresholds", async () => {
  const input = frame(8, 8);
  for (const option of ["planes=0", "alpha=0", "beta=0", "gamma=0"]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
    const [output] = await deblock([input], `filter=weak:${option}`, budget);
    assert.equal(output, input);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

it("honors cancellation before allocating output", async () => {
  const reason = new Error("cancel before deblock");
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  await assert.rejects(deblock([frame(8, 8)], "filter=weak", budget, AbortSignal.abort(reason)), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("does not reserve output when any strong threshold is zero", async () => {
  const input = frame(8, 8);
  for (const option of ["planes=0", "alpha=0", "beta=0", "gamma=0", "delta=0"]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
    const [output] = await deblock([input], `filter=strong:${option}`, budget);
    assert.equal(output, input);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});
