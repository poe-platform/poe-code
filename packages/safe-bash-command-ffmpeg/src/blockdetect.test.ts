import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function run(input: Buffer, width: number, height: number, filter = "blockdetect,metadata=mode=print", options?: FfmpegCommandsOptions, logLevel = "info") {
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

// Recorded FFmpeg 7.0.2 scores. The gradients accumulate across frames.
for (const [width, height, scores, mean, sha256] of [
  [32, 32, ["9.193761", "9.642976", "10.464391", "10.491906"], "9.9482584", "70aa8d4243f53ea9f149a7437205f8a5338655a84638922ab5fefe253bf60e2b"],
  [64, 48, ["9.412496", "9.407990", "9.535289", "9.714062"], "9.5174592", "522a1bb3c1bded55621c1c7f2b615df14fb387659a86166a23eb1979c05d5740"],
  [64, 48, ["9.412496", "9.407990", "9.535289", "9.714062", "9.778511", "9.832687", "9.859337", "9.816674"], "9.6696308", "61b3ca841cf3f3bb69c2aa0cb88b4c123e1f2cbc1b66d3745e0eed0230e402ce"]
] as const) {
  it(`matches recorded block scores, timestamps and bytes for ${width}x${height}/${scores.length}`, async () => {
    const input = Buffer.alloc(width * height * scores.length);
    for (let n = 0; n < scores.length; n++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      input[(n * height + y) * width + x] = (x * 7 + y * 3 + n * 11 + Math.floor(x / 8) * 40) % 256;
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, scores.map((score, n) =>
      `frame:${n}    pts:${n}       pts_time:${n / 4}\nlavfi.block=${score}\n`).join("") +
      `[blockdetect] block mean: ${mean}\n`);
  });
}

it("preserves upstream metadata and shifted clocks", async () => {
  const { result, stderr, output } = await run(Buffer.from([10, 20]), 1, 1,
    "setpts=PTS+4,metadata=add:key=origin:value=test,blockdetect,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from([10, 20]));
  assert.equal(stderr, "frame:0    pts:4       pts_time:1\norigin=test\nlavfi.block=0.000000\n" +
    "frame:1    pts:5       pts_time:1.25\norigin=test\nlavfi.block=0.000000\n[blockdetect] block mean: 0.0000000\n");
});

it("honors log level and the null control", async () => {
  for (const [filter, level] of [["blockdetect", "error"], ["null", "info"]]) {
    const input = Buffer.alloc(64, 80);
    const { result, stderr, output } = await run(input, 8, 8, filter, undefined, level);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, "");
  }
});

it("keeps replay lazy through the detector", async () => {
  const { result, stderr, output } = await run(Buffer.from([10]), 1, 1,
    "loop=loop=-1:size=1,blockdetect,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from([10, 10, 10]));
  assert.equal(stderr, "[blockdetect] block mean: 0.0000000\n");
});

it("bounds diagnostics before replacing output", async () => {
  for (const filter of ["blockdetect", "blockdetect,metadata=print"]) {
    const { result, stderr, output } = await run(Buffer.from([10]), 1, 1, filter, { limits: { maxOutputBytes: 20 } });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("maxOutputBytes"), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});

it("validates period and plane options", async () => {
  for (const filter of ["blockdetect=period_min=1", "blockdetect=period_max=65", "blockdetect=planes=16", "blockdetect=unknown=1", "blockdetect=3:24:1:0"]) {
    const { result, output } = await run(Buffer.from([10]), 1, 1, filter);
    assert.notEqual(result.exitCode, 0);
    assert.equal(output.toString(), "KEEP");
  }
});

it("accepts named/positional periods and disables the gray plane when unselected", async () => {
  for (const filter of ["blockdetect=2:64:0", "blockdetect=period_min=32:period_max=2:planes=1", "blockdetect=planes=2"]) {
    const { result, stderr, output } = await run(Buffer.alloc(32 * 32), 32, 32, filter, undefined, "verbose");
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, 32 * 32);
    assert.equal(stderr, "[blockdetect] block: 0.0000000\n[blockdetect] block mean: 0.0000000\n");
  }
});
