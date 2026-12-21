import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(input: Buffer, width: number, height: number, filter = "vfrdet", options?: FfmpegCommandsOptions, logLevel = "info") {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", logLevel, "-y", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// FFmpeg 7.0.2 recordings; omit its unused graph's VFR:-nan initialization log.
for (const [width, height, frames, sha256, summary] of [
  [32, 32, 4, "defa071691c7ae97f9fbd8def166ae16443a5c7480fe67dd8bb10b800153140a", "VFR:0.000000 (0/3)"],
  [64, 48, 4, "d3efecbbcfa74e52908fca04b745bc8a57566fe1d4e11fe03f02e9ece33bb729", "VFR:0.000000 (0/3)"],
  [64, 48, 8, "9ac14020b386ad8b8b1adda24e47f7c7982f314c56d34e9001d1b491c5a63370", "VFR:0.000000 (0/7)"]
] as const) {
  it(`matches recorded vfrdet diagnostics and pixels for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, `[vfrdet] ${summary}\n`);
  });
}

it("keeps timestamp changes and counts successive intervals", async () => {
  const input = Buffer.from([10, 20, 30, 40]);
  const { result, stderr, output } = await run(input, 1, 1, "setpts=N*N,vfrdet,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.ok(stderr.includes("[vfrdet] VFR:0.666667 (2/1) min: 1 max: 5 avg: 4\n"), stderr);
});

it("counts only frames demanded by a downstream trim", async () => {
  const { result, stderr, output } = await run(Buffer.from([90]), 1, 1, "loop=loop=-1:size=1,vfrdet,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from([90, 90, 90]));
  assert.equal(stderr, "[vfrdet] VFR:0.000000 (0/3)\n");
});

it("honors diagnostic severity and the null control", async () => {
  for (const [filter, level] of [["vfrdet", "error"], ["null", "info"]]) {
    const input = Buffer.from([1, 2, 3, 4]);
    const { result, stderr, output } = await run(input, 1, 1, filter, undefined, level);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, "");
  }
});

it("bounds diagnostics before replacing output", async () => {
  const { result, stderr, output } = await run(Buffer.from([1, 2, 3, 4]), 1, 1, "vfrdet", { limits: { maxOutputBytes: 20 } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(output.toString(), "KEEP");
});
