import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/idet.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter = "idet", options?: FfmpegCommandsOptions, logLevel = "info") {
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

// Recorded FFmpeg 7.0.2 results; omit the empty graph-initialization summary.
for (const { width, height, frames, sha256, summary } of cases) {
  it(`matches native idet classifications and output bytes for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, summary);
  });
}

it("preserves timestamps and upstream metadata, including the final single frame", async () => {
  const input = Buffer.alloc(64, 80);
  const { result, stderr, output } = await run(input, 8, 8,
    "setpts=PTS+4,metadata=add:key=origin:value=test,idet,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.ok(stderr.startsWith("frame:0    pts:4       pts_time:1\norigin=test\n"), stderr);
  assert.ok(stderr.includes("lavfi.idet.repeated.neither=1.00\n"), stderr);
  assert.ok(stderr.includes("lavfi.idet.single.current_frame=undetermined\n"), stderr);
  assert.ok(stderr.includes("lavfi.idet.multiple.undetermined=1.00\n"), stderr);
});

it("honors log level and the null control", async () => {
  for (const [filter, logLevel] of [["idet", "error"], ["null", "info"]]) {
    const input = Buffer.alloc(64, 80);
    const { result, stderr, output } = await run(input, 8, 8, filter, undefined, logLevel);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, "");
  }
});

it("stops infinite replay at downstream trim", async () => {
  const input = Buffer.alloc(64, 80);
  const { result, stderr, output } = await run(input, 8, 8, "loop=loop=-1:size=1,idet,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input, input, input]));
  assert.ok(stderr.includes("Repeated Fields: Neither:     4 Top:     0 Bottom:     0\n"), stderr);
});

it("bounds summary diagnostics before replacing output", async () => {
  const { result, output, stderr } = await run(Buffer.alloc(64), 8, 8, "idet", { limits: { maxOutputBytes: 128 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(output.toString(), "KEEP");
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
});
