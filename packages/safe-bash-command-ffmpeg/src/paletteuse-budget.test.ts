import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { paletteuse } from "./paletteuse.js";

function frame(width = 16, height = 16, value = 100): MediaVideoFrame {
  const data = new Uint8Array(width * height * 4).fill(value);
  for (let offset = 3; offset < data.length; offset += 4) data[offset] = 255;
  return { width, height, data, ptsSeconds: 0, durationSeconds: 1 / 3, keyframe: true };
}
const palette = frame();
for (let offset = 0; offset < palette.data.length; offset += 4) {
  palette.data.fill(offset % 8 ? 255 : 0, offset, offset + 3);
}
const options = "dither=bayer:bayer_scale=0";

it("reserves the fixed palette and every retained output, releasing storage on failure", async () => {
  const input = frame();
  const baseline = new MediaBudgetTracker();
  await paletteuse([input, input], [palette], options, baseline);
  const peak = baseline.getStats().peakMemoryBytes;
  assert.equal(baseline.getStats().currentMemoryBytes, input.data.length * 2);
  for (const maximum of [1, peak - input.data.length - 1, peak - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: maximum });
    await assert.rejects(paletteuse([input, input], [palette], options, budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const exact = new MediaBudgetTracker({ maxMemoryBytes: peak });
  await paletteuse([input, input], [palette], options, exact);
  assert.equal(exact.getStats().peakMemoryBytes, peak);
});

it("meters frames and pixels before allocating output", async () => {
  for (const limits of [{ maxFrames: 1 }, { maxPixelsPerFrame: 255 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(paletteuse([frame(), frame()], [palette], options, budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

for (const rectangle of [false, true]) {
  for (const cancel of [false, true]) {
    it(`checks ${cancel ? "cancellation" : "CPU"} inside ${rectangle ? "rectangle scanning" : "pixel mapping"}`, async () => {
      const input = frame();
      const controller = new AbortController();
      const reason = new Error("stop palette mapping");
      const budget = new MediaBudgetTracker();
      let checks = 0;
      budget.checkCpu = () => {
        if (budget.getStats().decodedFrames === (rectangle ? 2 : 1) && ++checks === 2) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(paletteuse([input, input], [palette],
        options + (rectangle ? ":diff_mode=rectangle" : ""), budget, controller.signal), error => error === reason);
      assert.equal(checks, 2);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    });
  }
}

it("keeps absolute Bayer coordinates for an interior rectangle and never mutates input", async () => {
  const first = frame(), changed = frame();
  for (const [x, y] of [[3, 2], [6, 5]]) {
    const offset = (y! * changed.width + x!) * 4;
    changed.data.fill(110, offset, offset + 3);
  }
  const inputs = [first, changed, changed];
  const before = inputs.map(input => input.data.slice());
  const full = await paletteuse(inputs, [palette], options, new MediaBudgetTracker());
  const rectangle = await paletteuse(inputs, [palette], `${options}:diff_mode=rectangle`, new MediaBudgetTracker());
  assert.deepEqual(rectangle, full);
  assert.deepEqual(inputs.map(input => input.data), before);
  assert.notEqual(rectangle[1]!.data, rectangle[2]!.data);
});

it("rejects invalid options and oversized palettes without retained allocations", async () => {
  for (const argument of ["dither=unknown", "dither=bayer:bayer_scale=6", "dither=bayer:bayer_scale=-1",
    "dither=bayer:bayer_scale=1.5", "dither=bayer:bayer_scale=", "dither=bayer:diff_mode=bad",
    "dither=bayer:alpha_threshold=256", "dither=bayer:unknown=1"]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(paletteuse([frame()], [palette], argument, budget), /paletteuse:/);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
  for (const palettes of [[], [frame(17, 16)]]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(paletteuse([frame()], palettes, options, budget), /palette/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
