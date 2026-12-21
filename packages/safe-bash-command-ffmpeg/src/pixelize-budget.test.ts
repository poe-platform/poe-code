import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { pixelize } from "./pixelize.js";

function frame(width = 256, height = 256) {
  const pixels = new Uint8Array(width * height * 3).fill(128);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

it("admits retained planes and RGB output before allocating pixelize storage", async () => {
  const input = frame(8, 6);
  const bytes = input.native.pixels.length + input.data.length;
  await assert.rejects(pixelize([input], "w=3:h=4:p=2", new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 })),
    { limitName: "maxMemoryBytes" });
  const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
  const [output] = await pixelize([input], "w=3:h=4:p=2", budget);
  assert.equal(budget.getStats().peakMemoryBytes, bytes);
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.equal(output!.native!.rgba, output!.data);
  assert.notEqual(output!.native!.pixels, input.native.pixels);
  assert.ok(input.native.pixels.every(value => value === 128));
});

it("checks CPU inside a block larger than the cooperation interval", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("pixelize CPU budget");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 4) throw reason; };
  await assert.rejects(pixelize([frame()], "w=256:h=256:p=2", budget), error => error === reason);
  assert.equal(checks, 4);
});

it("yields for cancellation within a pixelize frame", async () => {
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop pixelize");
  let timer: ReturnType<typeof setImmediate> | undefined;
  budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
  try {
    await assert.rejects(pixelize([frame()], "w=256:h=256:p=5", budget, controller.signal), error => error === reason);
  } finally { clearImmediate(timer); }
});

it("rejects stale or unsupported native planes before filtering", async () => {
  const input = frame(8, 6);
  input.native.rgba = new Uint8Array(input.data.length);
  await assert.rejects(pixelize([input], "", new MediaBudgetTracker()), /retained 8-bit YUV444P/);
  input.native.rgba = input.data;
  input.native.format = 0;
  await assert.rejects(pixelize([input], "", new MediaBudgetTracker()), /retained 8-bit YUV444P/);
});
