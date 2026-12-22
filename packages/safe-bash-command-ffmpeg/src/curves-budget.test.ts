import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { curves } from "./curves.js";

function frame(width = 256, height = 256) {
  const data = new Uint8Array(width * height * 4).fill(128);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels: data, rgba: data, width, height, format: 26, colorspace: 0, fullRange: 0 } };
}

it("admits the curve lookup and output before allocation, then releases the lookup", async () => {
  const input = frame(8, 8);
  await assert.rejects(curves([input], "preset=darker", new MediaBudgetTracker({ maxMemoryBytes: 255 })),
    { limitName: "maxMemoryBytes" });
  await assert.rejects(curves([input], "preset=darker", new MediaBudgetTracker({ maxMemoryBytes: 511 })),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 512 });
  const [output] = await curves([input], "preset=darker", budget);
  assert.equal(budget.getStats().peakMemoryBytes, 512);
  assert.equal(budget.getStats().currentMemoryBytes, 256);
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.equal(output!.native, undefined);
  assert.ok(input.data.every(value => value === 128));
  assert.ok(output!.data.every((value, index) => index % 4 === 3 ? value === 128 : value < 128));
});

it("checks CPU during pixel work", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("curves CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  await assert.rejects(curves([frame()], "preset=strong_contrast", budget), error => error === reason);
  assert.equal(checks, 4);
});

it("yields for cancellation within a curves frame", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop curves");
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(curves([frame()], "preset=lighter", budget, controller.signal), error => error === reason);
  } finally { clearImmediate(timer); }
});
