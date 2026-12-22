import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { lut3d } from "./lut3d.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: red-fastest 2x2x2 RGB cube, endpoints, and varying alpha.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/lut3d-trilinear.json.gz", import.meta.url))).toString()) as
  { case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string }[];

for (const { case: fixture, expectedHex } of recordings) {
  it(`matches recorded lut3d trilinear pixels: ${fixture.name}`, async () => {
    const files = Object.fromEntries(Object.entries(fixture.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
    const volume = Volume.fromJSON(files);
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), expectedHex);
    for (const [name, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(name), bytes);
  });
}

const cube = new TextEncoder().encode("LUT_3D_SIZE 2\n" + "-1 0.5 2\n".repeat(8));
const readCube = async () => cube;
const frame = (width = 8, height = 8) => ({ width, height,
  data: new Uint8Array(width * height * 4).fill(127),
  ptsSeconds: 2, durationSeconds: 0.5, keyframe: true });

it("clips and truncates interpolated RGB while preserving alpha and frame timing", async () => {
  const input = frame();
  input.data.set([0, 0, 0, 19, 255, 255, 255, 23]);
  const native = { pixels: input.data, rgba: input.data, width: 8, height: 8, format: 26, colorspace: 2, fullRange: 1 };
  const [output] = await lut3d([{ ...input, native }], "/map.cube:1:first", new MediaBudgetTracker(), readCube);
  assert.deepEqual(output!.data.slice(0, 12), new Uint8Array([0, 127, 255, 19, 0, 127, 255, 23, 0, 127, 255, 127]));
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.equal(output!.keyframe, input.keyframe);
  assert.equal(output!.native, undefined);
  assert.equal(input.data[0], 0);
  assert.equal(input.data[8], 127);
});

it("reserves trilinear cube and output storage and cleans up memory on every limit failure", async () => {
  const input = frame(), budget = new MediaBudgetTracker();
  await lut3d([input, input], "/map.cube:1", budget, readCube);
  assert.equal(budget.getStats().currentMemoryBytes, input.data.length * 2);
  const peak = budget.getStats().peakMemoryBytes;
  for (const limits of [{ maxMemoryBytes: cube.length * 4 - 1 },
    { maxMemoryBytes: cube.length * 4 + 95 }, { maxMemoryBytes: peak - 1 },
    { maxFrames: 1 }, { maxPixelsPerFrame: 63 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(17);
    await assert.rejects(lut3d([input, input], "/map.cube:1", limited, readCube),
      { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, 17);
  }
});

it("meters trilinear interpolation work for every pixel", async () => {
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { checks++; };
  await lut3d([frame(32, 24)], "/map.cube:1", budget, readCube);
  assert.ok(checks >= 32 * 24);
});

for (const cancel of [false, true]) {
  it(`releases trilinear outputs after ${cancel ? "cancellation" : "CPU exhaustion"} within the second frame`, async () => {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop trilinear interpolation");
    let checks = 0;
    budget.checkCpu = () => {
      if (budget.getStats().currentMemoryBytes <= cube.length * 4 + 96 + 8 * 8 * 4) return;
      if (++checks !== 3) return;
      if (cancel) controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(lut3d([frame(), frame()], "/map.cube:1", budget, readCube, controller.signal),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.equal(checks, 3);
  });
}
