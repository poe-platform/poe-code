import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { palettegen } from "./palettegen.js";

function frame(pixels = 1024, colors = 8): MediaVideoFrame {
  const data = new Uint8Array(pixels * 4);
  for (let pixel = 0; pixel < pixels; pixel++) {
    const color = pixel % colors;
    data[pixel * 4] = color >> 8;
    data[pixel * 4 + 1] = color & 255;
    data[pixel * 4 + 3] = 255;
  }
  return { width: pixels, height: 1, data, ptsSeconds: 0, durationSeconds: 1 / 3, keyframe: true };
}

it("bounds color storage and retains only the emitted palette allocation", async () => {
  const input = frame();
  const before = input.data.slice();
  const baseline = new MediaBudgetTracker();
  const output = await palettegen([input, input], "", baseline);
  assert.equal(output.length, 1);
  assert.equal(output[0]!.width, 16);
  assert.equal(output[0]!.height, 16);
  assert.equal(baseline.getStats().decodedFrames, 1);
  assert.equal(baseline.getStats().currentMemoryBytes, 1024);
  assert.deepEqual(input.data, before);
  const peak = baseline.getStats().peakMemoryBytes;
  for (const maximum of [1, peak - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum });
    await assert.rejects(palettegen([input], "", budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  await palettegen([input], "", new MediaBudgetTracker({ maxMemoryBytes: peak }));
});

it("accounts for each palette frame and its 256 pixels before allocation", async () => {
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 255 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(palettegen([frame(8)], "", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker({ maxFrames: 1 });
  await palettegen([frame()], "", budget);
  await assert.rejects(palettegen([frame()], "", budget), { limitName: "maxFrames" });
  assert.equal(budget.getStats().currentMemoryBytes, 1024);
});

for (const cancel of [false, true]) it(`checks ${cancel ? "cancellation" : "CPU"} within a frame`, async () => {
  const controller = new AbortController();
  const reason = new Error("stop scanning colors");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => {
    if (++checks === 3) {
      if (cancel) controller.abort(reason);
      else throw reason;
    }
  };
  await assert.rejects(palettegen([frame(4096)], "", budget, controller.signal), error => error === reason);
  assert.equal(checks, 3);
  assert.equal(budget.getStats().decodedFrames, 0);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects color reduction and unsupported options without leaking memory", async () => {
  for (const [input, argument] of [[frame(256, 256), ""], [frame(257, 257), "reserve_transparent=0"],
    [frame(), "reserve_transparent=2"], [frame(), "stats_mode=single"]] as const) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(palettegen([input], argument, budget), /palettegen:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const output = await palettegen([frame(256, 256)], "reserve_transparent=0", new MediaBudgetTracker());
  assert.equal(output[0]!.data[1023], 255);
});

it("returns no palette for no frames and checks an already cancelled call", async () => {
  assert.deepEqual(await palettegen([], "", new MediaBudgetTracker()), []);
  const controller = new AbortController();
  const reason = new Error("cancelled");
  controller.abort(reason);
  const budget = new MediaBudgetTracker();
  await assert.rejects(palettegen([frame()], "", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});
