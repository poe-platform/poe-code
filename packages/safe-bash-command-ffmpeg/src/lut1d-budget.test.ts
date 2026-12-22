import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { lut1d } from "./lut1d.js";

const cube = new TextEncoder().encode('TITLE "nearest"\n# clipped RGB knots\nLUT_1D_SIZE 2\n-1 0.5 2\n1 0 0\n');
const readCube = async () => cube;
function frame(width = 8, height = 8): MediaVideoFrame {
  return { width, height, data: new Uint8Array(width * height * 4).fill(127), ptsSeconds: 0, durationSeconds: 1, keyframe: true };
}

it("reserves LUT and retained frame storage and releases scratch memory", async () => {
  const input = frame(), budget = new MediaBudgetTracker();
  const [output] = await lut1d([input], "file=/map.cube:interp=nearest", budget, readCube);
  assert.deepEqual(output!.data.slice(0, 4), new Uint8Array([0, 127, 255, 127]));
  assert.deepEqual(input.data, new Uint8Array(input.data.length).fill(127));
  assert.equal(budget.getStats().currentMemoryBytes, input.data.length);
  assert.ok(budget.getStats().peakMemoryBytes > input.data.length);
  for (const limits of [{ maxMemoryBytes: 1 }, { maxMemoryBytes: budget.getStats().peakMemoryBytes - 1 },
    { maxFrames: 0 }, { maxPixelsPerFrame: 63 }]) {
    const limited = new MediaBudgetTracker(limits);
    await assert.rejects(lut1d([input], "file=/map.cube:interp=0", limited, readCube), { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
});

it("checks cancellation within a frame and releases all retained outputs", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop LUT lookup");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 5) controller.abort(reason); };
  await assert.rejects(lut1d([frame(128, 128)], "file=/map.cube:interp=nearest", budget, readCube, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("discards stale native pixels after lut1d", async () => {
  const input = frame();
  const native = { pixels: input.data, rgba: input.data, width: 8, height: 8, format: 26, colorspace: 2, fullRange: 1 };
  const [output] = await lut1d([{ ...input, native }], "/map.cube:0", new MediaBudgetTracker(), readCube);
  assert.equal(output!.native, undefined);
});

for (const text of ["", "LUT_1D_SIZE 1\n0 0 0", "LUT_1D_SIZE 65537", "LUT_1D_SIZE 2\n0 0 0",
  "LUT_1D_SIZE 2\n0 0 0\n1 NaN 1", "LUT_1D_SIZE 2\n0 0 0\n1 1 1\n2 2 2", "LUT_3D_SIZE 2"])
  it(`rejects malformed cube: ${JSON.stringify(text)}`, async () => {
    const budget = new MediaBudgetTracker();
    await assert.rejects(lut1d([frame()], "file=/map.cube:interp=nearest", budget,
      async () => new TextEncoder().encode(text)), /lut1d:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });

for (const argument of ["", "interp=nearest", "file=/map.cube:interp=invalid", "file=/map.cube:interp=nearest:unknown=1"])
  it(`rejects unsupported LUT options: ${argument}`, async () => {
    await assert.rejects(lut1d([frame()], argument, new MediaBudgetTracker(), readCube), /lut1d:/);
  });
