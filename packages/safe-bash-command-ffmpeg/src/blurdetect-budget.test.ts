import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { blurdetect } from "./blurdetect.js";

const quiet = { logLevel: 0, async write() {} };

function frame(width = 128, height = 128) {
  const pixels = new Uint8Array(width * height);
  for (let y = 4; y < height - 4; y++) pixels.fill(200, y * width + 4, y * width + width - 4);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
}

async function collect(frames: ReturnType<typeof blurdetect>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}

it("reuses scratch across frames while retaining original pixels and clocks", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 5 * 128 * 128 + 4 + 384 });
  const output = await collect(blurdetect([input, input], "", "gray", budget, quiet));
  for (const value of output) {
    assert.equal(value.data, input.data);
    assert.equal(value.native, input.native);
    assert.equal(value.ptsSeconds, input.ptsSeconds);
    assert.equal(value.durationSeconds, input.durationSeconds);
    assert.equal(value.filterMetadata!["lavfi.blur"], "4.100000");
  }
  assert.equal(budget.getStats().peakMemoryBytes, 5 * 128 * 128 + 4 + 384);
  assert.equal(budget.getStats().currentMemoryBytes, 384);
});

it("charges scratch and retained metadata before allocation", async () => {
  for (const limit of [5 * 128 * 128 + 4 - 1, 5 * 128 * 128 + 4 + 200]) {
    await assert.rejects(collect(blurdetect([frame(), frame()], "", "gray",
      new MediaBudgetTracker({ maxMemoryBytes: limit }), quiet)), { limitName: "maxMemoryBytes" });
  }
});

it("checks pixel work throughout smoothing, edge detection, and width searches", async () => {
  for (const stop of [3, 16, 20, 24, 40, 70]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("pixel work exhausted");
    let checks = 0, writes = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(collect(blurdetect([frame()], "", "gray", budget,
      { logLevel: 32, async write() { writes++; } })), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.equal(writes, 0);
  }
});

it("cancels inside a frame and releases scratch without a summary", async () => {
  const controller = new AbortController();
  const reason = new Error("stop blurdetect");
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(blurdetect([frame(256, 256)], "", "gray", budget,
    { logLevel: 32, async write() { assert.fail("summary after cancellation"); } }, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("stops its source without reading ahead and releases scratch on early return", async () => {
  let read = 0, closed = false;
  const input = frame();
  async function* source() {
    try { while (true) { read++; yield input; } }
    finally { closed = true; }
  }
  const budget = new MediaBudgetTracker();
  const frames = blurdetect(source(), "", "gray", budget, quiet);
  await frames.next();
  assert.equal(read, 1);
  await frames.return(undefined);
  assert.equal(closed, true);
  assert.equal(budget.getStats().currentMemoryBytes, 192);
});

it("bounds both verbose and summary diagnostics and preserves sink failures", async () => {
  for (const logLevel of [32, 40]) {
    await assert.rejects(collect(blurdetect([frame()], "", "gray",
      new MediaBudgetTracker({ maxOutputBytes: 1 }), { logLevel, async write() { assert.fail("unbounded diagnostic"); } })),
    { limitName: "maxOutputBytes" });
    const reason = new Error("sink failed");
    const budget = new MediaBudgetTracker();
    await assert.rejects(collect(blurdetect([frame()], "", "gray", budget,
      { logLevel, async write() { throw reason; } })), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, logLevel === 32 ? 192 : 0);
  }
});

it("rejects changing dimensions and unsupported formats", async () => {
  const input = frame();
  for (const frames of [[input, frame(4, 4)], [{ ...input, native: { ...input.native, format: 0 } }]]) {
    await assert.rejects(collect(blurdetect(frames, "", "yuv420p", new MediaBudgetTracker(), quiet)), /blurdetect:/);
  }
});

it("reads current grayscale pixels after upstream filters invalidate native storage", async () => {
  const input = frame();
  for (let p = 0; p < input.native.pixels.length; p++) input.data[p * 4] = input.native.pixels[p]!;
  const invalidated = { ...input, native: { ...input.native, rgba: new Uint8Array(0) } };
  const output = await collect(blurdetect([invalidated], "", "gray", new MediaBudgetTracker(), quiet));
  assert.equal(output[0]!.filterMetadata!["lavfi.blur"], "4.100000");
  assert.equal(output[0]!.data, input.data);
});

it("bounds cumulative detector diagnostics, including the final summary", async () => {
  for (const logLevel of [32, 40]) {
    const budget = new MediaBudgetTracker({ maxOutputBytes: 50 });
    const frames = collect(blurdetect([frame(), frame()], "", "gray", budget,
      { logLevel, async write() {} }));
    if (logLevel === 40) await assert.rejects(frames, { limitName: "maxOutputBytes" });
    else await frames;
  }
});
