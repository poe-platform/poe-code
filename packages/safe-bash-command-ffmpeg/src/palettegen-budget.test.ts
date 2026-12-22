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

it("rejects invalid and unsupported options without leaking memory", async () => {
  for (const [input, argument] of [[frame(), "max_colors=1"], [frame(), "max_colors=257"], [frame(), "max_colors=2"],
    [frame(), "max_colors=4.5"], [frame(), "max_colors=NaN"], [frame(), "max_colors="],
    [frame(), "reserve_transparent=2"], [frame(), "stats_mode=single"], [frame(), "stats_mode=unknown"]] as const) {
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

for (const mode of ["full", "diff"]) it(`bounds growing ${mode} histograms without releasing caller-owned memory`, async () => {
  const input = frame(1024, 1024);
  const baseline = new MediaBudgetTracker();
  const argument = `stats_mode=${mode}:max_colors=4:reserve_transparent=0`;
  await palettegen([input, input], argument, baseline);
  const peak = baseline.getStats().peakMemoryBytes;
  for (const limit of [Math.floor(peak / 2), peak - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: input.data.length + limit });
    budget.allocateMemory(input.data.length);
    await assert.rejects(palettegen([input, input], argument, budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, input.data.length);
  }
  const output = await palettegen([input, input], argument, new MediaBudgetTracker({ maxMemoryBytes: peak }));
  assert.equal(output.length, 1);
});

it("diff counts the previous color and ignores unchanged pixels", async () => {
  const first = frame(2);
  first.data.set([255, 0, 0, 255, 255, 0, 0, 255]);
  const second = { ...first, data: first.data.slice() };
  second.data.set([0, 0, 255, 255]);
  const argument = "max_colors=4:reserve_transparent=0";
  const [diff] = await palettegen([first, second, second], `stats_mode=diff:${argument}`, new MediaBudgetTracker());
  const [full] = await palettegen([first, second, second], `stats_mode=full:${argument}`, new MediaBudgetTracker());
  for (let offset = 0; offset < diff!.data.length; offset += 4) {
    assert.deepEqual(diff!.data.subarray(offset, offset + 4), new Uint8Array([255, 0, 0, 255]));
  }
  assert.notDeepEqual(diff!.data, full!.data);
});

it("rejects mismatched diff dimensions and nonopaque frames with no retained scratch", async () => {
  const transparent = frame(2);
  transparent.data[3] = 0;
  for (const inputs of [[frame(2), frame(3)], [frame(2), transparent], [{ ...frame(2), width: 3 }]]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(palettegen(inputs, "stats_mode=diff", budget), /palettegen:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

for (const cancel of [false, true]) it(`checks ${cancel ? "cancellation" : "CPU"} during color reduction`, async () => {
  const controller = new AbortController();
  const reason = new Error("stop reducing colors");
  const budget = new MediaBudgetTracker();
  const input = frame(4096, 4096);
  let checks = 0;
  budget.checkCpu = () => {
    // Beyond the input/histogram scans, before a palette is emitted.
    if (++checks === 80) {
      if (cancel) controller.abort(reason);
      else throw reason;
    }
  };
  await assert.rejects(palettegen([input], "max_colors=4", budget, controller.signal), error => error === reason);
  assert.equal(checks, 80);
  assert.equal(budget.getStats().decodedFrames, 0);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
