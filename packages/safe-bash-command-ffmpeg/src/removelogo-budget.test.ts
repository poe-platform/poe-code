import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { removelogo } from "./removelogo.js";

function fixture(width = 16, height = 12) {
  const size = width * height;
  const mask = new Uint8Array(size);
  mask[4 * width + 4] = 255;
  const bytes = Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`), mask]);
  const pixels = Uint8Array.from({ length: size * 3 / 2 }, (_, i) => i % 251);
  const data = new Uint8Array(size * 4);
  const frame = { width, height, data, ptsSeconds: 0.5, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 0, colorspace: 0, fullRange: 0 } };
  return { frame, bytes };
}
async function collect(frames: ReturnType<typeof removelogo>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}

it("reserves mask, output and conversion scratch before allocation and releases failures", async () => {
  const { frame, bytes } = fixture();
  for (const maxMemoryBytes of [bytes.length - 1, bytes.length + 48, bytes.length + 48 + 1056]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(collect(removelogo([frame], "f=/mask", budget, async () => bytes)), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("bounds mask dimensions and charges filtering work", async () => {
  const { frame, bytes } = fixture();
  for (const limits of [{ maxPixelsPerFrame: 191 }, { maxFrames: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(collect(removelogo([frame], "f=/mask", budget, async () => bytes)),
      { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.equal(budget.getStats().peakMemoryBytes, limits.maxPixelsPerFrame ? 0 : bytes.length + 48);
  }
});

it("releases mask and scratch on downstream close, retaining only output storage", async () => {
  const { frame, bytes } = fixture();
  const budget = new MediaBudgetTracker();
  const before = frame.native.pixels.slice();
  const frames = removelogo([frame, frame], "filename=/mask", budget, async () => bytes);
  const { value } = await frames.next();
  assert.ok(value);
  assert.equal(value.ptsSeconds, frame.ptsSeconds);
  assert.equal(value.durationSeconds, frame.durationSeconds);
  assert.deepEqual(frame.native.pixels, before);
  assert.notEqual(value.native!.pixels, frame.native.pixels);
  await frames.return(undefined);
  assert.equal(budget.getStats().currentMemoryBytes, frame.data.length + frame.native.pixels.length);
});

it("checks CPU and cancellation throughout mask scanning, filtering and conversion", async () => {
  const { frame, bytes } = fixture(256, 256);
  for (const stop of [2, 20, 40, 60, 85]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("stop removelogo");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(collect(removelogo([frame], "f=/mask", budget, async () => bytes)), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const controller = new AbortController(), reason = new Error("cancel removelogo");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 60) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(removelogo([frame], "f=/mask", budget, async () => bytes, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects missing or invalid masks and unsupported mask shapes", async () => {
  const { frame, bytes } = fixture();
  for (const argument of ["", "f=", "unknown=/mask", "f=/mask:unknown=1"]) {
    await assert.rejects(collect(removelogo([frame], argument, new MediaBudgetTracker(), async () => bytes)), /removelogo:/);
  }
  const edge = Buffer.from(bytes); edge[edge.length - 192] = 255;
  const joined = Buffer.from(bytes); joined[joined.length - 192 + 4 * 16 + 5] = 255;
  for (const mask of [bytes.subarray(0, bytes.length - 1), edge, joined, fixture(8, 8).bytes]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(collect(removelogo([frame], "f=/mask", budget, async () => mask)), /removelogo:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
