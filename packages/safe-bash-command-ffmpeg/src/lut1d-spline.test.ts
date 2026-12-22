import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { lut1d } from "./lut1d.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: non-monotonic five-knot RGB cube, endpoints, and varying alpha.
const recordings = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/lut1d-spline.json.gz", import.meta.url))).toString()) as
  { case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string }[];

for (const { case: fixture, expectedHex } of recordings) {
  it(`matches recorded lut1d spline pixels: ${fixture.name}`, async () => {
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

const cube = new TextEncoder().encode("LUT_1D_SIZE 2\n-1 0 2\n1 1 0\n");
const readCube = async () => cube;
const frame = (width = 8, height = 8) => ({ width, height,
  data: new Uint8Array(width * height * 4).fill(127),
  ptsSeconds: 2, durationSeconds: 0.5, keyframe: true });

it("spline interpolation clips, preserves alpha and timing, and drops stale native pixels", async () => {
  const input = frame();
  input.data.set([0, 0, 0, 19, 255, 255, 255, 23]);
  const native = { pixels: input.data, rgba: input.data, width: 8, height: 8, format: 26, colorspace: 2, fullRange: 1 };
  const [output] = await lut1d([{ ...input, native }], "file=/map.cube:interp=4", new MediaBudgetTracker(), readCube);
  // At 127/255, the repeated-endpoint spline is 126.875... before truncation.
  assert.deepEqual(output!.data.slice(0, 12), new Uint8Array([0, 0, 255, 19, 255, 255, 0, 23, 0, 126, 255, 127]));
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.equal(output!.native, undefined);
  assert.equal(input.data[8], 127);
});

it("reserves spline LUT and frame memory before allocation and releases failed output", async () => {
  const input = frame(), budget = new MediaBudgetTracker();
  await lut1d([input, input], "file=/map.cube:interp=spline", budget, readCube);
  assert.equal(budget.getStats().currentMemoryBytes, input.data.length * 2);
  const peak = budget.getStats().peakMemoryBytes;
  for (const limits of [{ maxMemoryBytes: cube.length * 4 - 1 },
    { maxMemoryBytes: cube.length * 4 + 23 }, { maxMemoryBytes: peak - 1 },
    { maxFrames: 1 }, { maxPixelsPerFrame: 63 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(17);
    await assert.rejects(lut1d([input, input], "file=/map.cube:interp=spline", limited, readCube),
      { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, 17);
  }
});

for (const cancel of [false, true]) {
  it(`releases spline LUT output after ${cancel ? "cancellation" : "CPU exhaustion"} inside interpolation`, async () => {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop spline interpolation");
    let pixelChecks = 0;
    budget.checkCpu = () => {
      if (budget.getStats().currentMemoryBytes <= cube.length * 4 + 24) return;
      if (++pixelChecks !== 20) return;
      if (cancel) controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(lut1d([frame()], "file=/map.cube:interp=spline", budget, readCube, controller.signal),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.ok(pixelChecks >= 20);
  });
}
