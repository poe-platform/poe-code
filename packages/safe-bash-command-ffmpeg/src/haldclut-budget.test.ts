import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { haldclut } from "./haldclut.js";

function frame(width = 8, height = 8): MediaVideoFrame {
  return { width, height, data: new Uint8Array(width * height * 4).fill(85), ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
}

it("charges retained Hald outputs and releases them on budget failure", async () => {
  const input = frame(), clut = frame();
  const baseline = new MediaBudgetTracker();
  await haldclut([input, input], [clut], "interp=nearest", baseline);
  assert.equal(baseline.getStats().currentMemoryBytes, input.data.length * 2);
  for (const limits of [{ maxMemoryBytes: input.data.length * 2 - 1 }, { maxFrames: 1 }, { maxPixelsPerFrame: 63 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(haldclut([input, input], [clut], "interp=nearest", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("checks cancellation inside a Hald frame and releases retained output", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop Hald lookup");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 3) controller.abort(reason); };
  await assert.rejects(haldclut([frame(128, 128)], [frame()], "interp=nearest", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("retains alpha and removes stale native pixels after Hald lookup", async () => {
  const input = frame(), original = input.data.slice();
  const native = { pixels: new Uint8Array(8 * 8 * 3), rgba: input.data, width: 8, height: 8, format: 2, colorspace: 2, fullRange: 1 };
  const [output] = await haldclut([{ ...input, native }], [frame()], "interp=nearest", new MediaBudgetTracker());
  assert.equal(output!.native, undefined);
  assert.equal(output!.data[3], 85);
  assert.deepEqual(input.data, original);
});

for (const argument of ["interp=linear", "interp=nearest:clut=invalid", "interp=nearest:repeatlast=2", "interp=nearest:shortest=", "interp=nearest:eof_action=invalid"]) {
  it(`rejects invalid Hald options: ${argument}`, async () => {
    await assert.rejects(haldclut([frame()], [frame()], argument, new MediaBudgetTracker()), /haldclut:/);
  });
}

it("rejects missing or malformed Hald lookup frames before allocating output", async () => {
  for (const reference of [[], [frame(7, 7)], [frame(8, 7)]]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(haldclut([frame()], reference, "interp=nearest", budget), /haldclut:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
