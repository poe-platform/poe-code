import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { smartblur } from "./smartblur.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg 7.0.2 outputs, with two frames per case and native 4:2:0 planes.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/smartblur-yuv420p.json.gz", import.meta.url))).toString()) as {
  size: string; input: string; cases: { filter: string; output: string }[];
}[];

for (const fixture of fixtures) {
  for (const reference of fixture.cases) {
    it(`matches YUV420P reference: ${fixture.size} ${reference.filter}`, async () => {
      const input = Buffer.from(fixture.input, "base64");
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", fixture.size,
          "-framerate", "4", "-i", "/in", "-vf", reference.filter, "-fps_mode", "passthrough",
          "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(reference.output, "base64"));
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}

function frame(width = 17, height = 9) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height + 2 * Math.ceil(width / 2) * Math.ceil(height / 2) }, (_, i) => i * 73 % 256);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 0, colorspace: 5, fullRange: 0 } };
}

for (const [width, height] of [[17, 9], [1, 1]]) {
  it(`preserves native format, timing and inactive luma at ${width}x${height}`, async () => {
    const input = frame(width, height);
    const before = input.native.pixels.slice();
    const budget = new MediaBudgetTracker();
    const output = await smartblur([input, { ...input, ptsSeconds: 1.5 }], "ls=0:cr=5:cs=1:ct=-7", "yuv420p", budget);
    assert.deepEqual(output.map(({ ptsSeconds, durationSeconds, keyframe }) => ({ ptsSeconds, durationSeconds, keyframe })), [
      { ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true },
      { ptsSeconds: 1.5, durationSeconds: 0.25, keyframe: true }
    ]);
    for (const result of output) {
      assert.equal(result.width, input.width);
      assert.equal(result.height, input.height);
      assert.equal(result.native!.format, 0);
      assert.equal(result.native!.rgba, result.data);
      assert.equal(result.native!.pixels.length, before.length);
      assert.deepEqual(result.native!.pixels.subarray(0, input.width * input.height), before.subarray(0, input.width * input.height));
    }
    assert.deepEqual(input.native.pixels, before);
    assert.equal(budget.getStats().currentMemoryBytes, 2 * (input.data.byteLength + before.byteLength));
  });
}

it("charges scratch using subsampled plane dimensions before allocation", async () => {
  const input = frame(256, 128);
  const retained = input.data.byteLength + input.native.pixels.byteLength;
  const scratch = 128 * 64 * 4 + (128 + 64) * 16 * 4 + 15 * 16;
  const budget = new MediaBudgetTracker();
  const allocate = budget.allocateMemory.bind(budget);
  const allocations: number[] = [];
  budget.allocateMemory = bytes => { allocations.push(bytes); allocate(bytes); };
  await smartblur([input], "ls=0:cr=5:cs=1", "yuv420p", budget);
  assert.deepEqual(allocations, [retained, scratch, scratch, retained + 128]);
  await assert.rejects(smartblur([input], "ls=0:cr=5:cs=1", "yuv420p",
    new MediaBudgetTracker({ maxMemoryBytes: retained + scratch - 1 })), { limitName: "maxMemoryBytes" });
});

for (const cancel of [false, true]) {
  it(`checks ${cancel ? "cancellation" : "CPU"} during YUV420P chroma work and releases scratch`, async () => {
    const input = frame(256, 128);
    const before = input.native.pixels.slice();
    const controller = new AbortController();
    const reason = new Error("stop YUV420P filtering");
    const budget = new MediaBudgetTracker();
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 4) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(smartblur([input], "ls=0:cr=5:cs=1", "yuv420p", budget, controller.signal), error => error === reason);
    assert.deepEqual(input.native.pixels, before);
    assert.equal(budget.getStats().currentMemoryBytes, input.data.byteLength + input.native.pixels.byteLength);
  });
}

for (const options of ["ls=0:cs=0", "enable=0"]) {
  it(`checks cancellation between inactive YUV420P frames: ${options}`, async () => {
    const input = frame();
    const controller = new AbortController();
    const reason = new Error("stop inactive frames");
    const budget = new MediaBudgetTracker();
    budget.checkCpu = () => controller.abort(reason);
    await assert.rejects(smartblur([input, input], options, "yuv420p", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}
