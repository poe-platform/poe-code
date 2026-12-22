import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { lut3d } from "./lut3d.js";

const cube = new TextEncoder().encode('TITLE "nearest"\n# red-fastest corners\nLUT_3D_SIZE 2\n' +
  '-1 0.5 2\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n');
const readCube = async () => cube;
function frame(width = 8, height = 8): MediaVideoFrame {
  return { width, height, data: new Uint8Array(width * height * 4).fill(127),
    ptsSeconds: 2, durationSeconds: 0.5, keyframe: true };
}

it("selects the nearest RGB corner, clips and truncates bytes, and preserves alpha and timing", async () => {
  const input = frame();
  input.data.set([127, 127, 127, 19, 128, 127, 127, 23, 127, 128, 127, 31, 127, 127, 128, 41]);
  const native = { pixels: input.data, rgba: input.data, width: 8, height: 8, format: 26, colorspace: 2, fullRange: 1 };
  const [output] = await lut3d([{ ...input, native }], "/map.cube:0:first", new MediaBudgetTracker(), readCube);
  assert.deepEqual(output!.data.slice(0, 16), new Uint8Array([
    0, 127, 255, 19, 255, 0, 0, 23, 0, 255, 0, 31, 0, 0, 255, 41
  ]));
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.equal(output!.keyframe, input.keyframe);
  assert.equal(output!.native, undefined);
  assert.equal(input.data[0], 127);
});

for (const interpolation of ["nearest", "tetrahedral"]) {
  it(`${interpolation} reserves cube and output memory and leaves existing reservations intact on failure`, async () => {
    const input = frame(), budget = new MediaBudgetTracker();
    await lut3d([input, input], `file=/map.cube:interp=${interpolation}`, budget, readCube);
    assert.equal(budget.getStats().currentMemoryBytes, input.data.length * 2);
    const peak = budget.getStats().peakMemoryBytes;
    for (const limits of [{ maxMemoryBytes: cube.length * 4 - 1 },
      { maxMemoryBytes: cube.length * 4 + 95 }, { maxMemoryBytes: peak - 1 },
      { maxFrames: 1 }, { maxPixelsPerFrame: 63 }]) {
      const limited = new MediaBudgetTracker(limits);
      limited.allocateMemory(17);
      await assert.rejects(lut3d([input, input], `file=/map.cube:interp=${interpolation}`, limited, readCube),
        { limitName: Object.keys(limits)[0] });
      assert.equal(limited.getStats().currentMemoryBytes, 17);
    }
  });

  it(`${interpolation} meters work for every pixel`, async () => {
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => { checks++; };
    await lut3d([frame(32, 24)], `file=/map.cube:interp=${interpolation}`, budget, readCube);
    assert.ok(checks >= 32 * 24);
  });

  for (const cancel of [false, true]) {
    it(`${interpolation} releases all output after ${cancel ? "cancellation" : "CPU exhaustion"} during the second frame`, async () => {
      const budget = new MediaBudgetTracker(), controller = new AbortController();
      const reason = new Error(`stop ${interpolation} interpolation`);
      let checks = 0;
      budget.checkCpu = () => {
        if (budget.getStats().currentMemoryBytes <= cube.length * 4 + 96 + 8 * 8 * 4) return;
        if (++checks !== 3) return;
        if (cancel) controller.abort(reason);
        else throw reason;
      };
      await assert.rejects(lut3d([frame(), frame()], `file=/map.cube:interp=${interpolation}`, budget, readCube, controller.signal),
        error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
      assert.equal(checks, 3);
    });
  }
}

it("rejects cancellation before reading the cube", async () => {
  const controller = new AbortController(), reason = new Error("stop before reading");
  controller.abort(reason);
  await assert.rejects(lut3d([frame()], "/map.cube:0", new MediaBudgetTracker(),
    async () => { assert.fail("must not read"); }, controller.signal), error => error === reason);
});

for (const text of ["", "LUT_3D_SIZE 1", "LUT_3D_SIZE 257", "LUT_3D_SIZE 2\n0 0 0",
  "LUT_3D_SIZE 2\n0 NaN 1", "LUT_3D_SIZE 2\n0 1e100 1", "LUT_3D_SIZE 2\nLUT_3D_SIZE 2",
  "LUT_3D_SIZE 2\n" + "0 0 0\n".repeat(9), "LUT_1D_SIZE 2"])
  it(`rejects malformed cube: ${JSON.stringify(text)}`, async () => {
    const budget = new MediaBudgetTracker();
    await assert.rejects(lut3d([frame()], "/map.cube:0", budget,
      async () => new TextEncoder().encode(text)), /lut3d:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });

for (const argument of ["", "interp=nearest", "file=/map.cube:interp=invalid",
  "file=/map.cube:interp=nearest:clut=invalid", "file=/map.cube:interp=nearest:unknown=1"])
  it(`rejects unsupported LUT options: ${argument}`, async () => {
    await assert.rejects(lut3d([frame()], argument, new MediaBudgetTracker(), readCube), /lut3d:/);
  });
