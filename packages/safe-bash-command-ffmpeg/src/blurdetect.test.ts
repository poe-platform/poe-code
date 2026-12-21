import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/blurdetect.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter = "blurdetect,metadata=mode=print", options?: FfmpegCommandsOptions, logLevel = "info") {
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

// Recorded FFmpeg 7.0.2 results; input hashes also verify the compact fixture recipe.
for (const { width, height, frames, sha256, diagnostics } of cases) {
  it(`matches native blur detection and every output byte for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, diagnostics.replace("blur mean:", "[blurdetect] blur mean:"));
  });
}

it("preserves upstream metadata and shifted timestamps on smooth frames", async () => {
  const input = Buffer.alloc(32, 80);
  const { result, stderr, output } = await run(input, 4, 4, "setpts=PTS+4,metadata=add:key=origin:value=test,blurdetect,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.equal(stderr, "frame:0    pts:4       pts_time:1\norigin=test\nlavfi.blur=-nan\n" +
    "frame:1    pts:5       pts_time:1.25\norigin=test\nlavfi.blur=-nan\n[blurdetect] blur mean: -nan\n");
});

it("honors log level and passes the null control", async () => {
  for (const [filter, logLevel] of [["blurdetect", "error"], ["null", "info"]]) {
    const input = Buffer.alloc(16, 80);
    const { result, stderr, output } = await run(input, 4, 4, filter, undefined, logLevel);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, "");
  }
});

it("supports bounded downstream demand through infinite replay", async () => {
  const input = Buffer.alloc(16, 200);
  const { result, stderr, output } = await run(input, 4, 4, "loop=loop=-1:size=1,blurdetect,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input, input, input]));
  assert.equal(stderr, "[blurdetect] blur mean: -nan\n");
});

it("bounds metadata diagnostics before replacing output", async () => {
  const { result, output, stderr } = await run(Buffer.alloc(16), 4, 4, undefined, { limits: { maxOutputBytes: 48 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(output.toString(), "KEEP");
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
});

it("rejects unsupported options explicitly", async () => {
  const { result, output, stderr } = await run(Buffer.alloc(16), 4, 4, "blurdetect=radius=20");
  assert.notEqual(result.exitCode, 0);
  assert.equal(output.toString(), "KEEP");
  assert.ok(stderr.includes("blurdetect: unsupported options"), stderr);
});

it("counts metadata diagnostics cumulatively across frames", async () => {
  const input = Buffer.alloc(32);
  const single = await run(input.subarray(0, 16), 4, 4, undefined, { limits: { maxOutputBytes: 90 } });
  assert.equal(single.result.exitCode, 0, single.stderr);
  const multiple = await run(input, 4, 4, undefined, { limits: { maxOutputBytes: 90 } });
  assert.notEqual(multiple.result.exitCode, 0);
  assert.equal(multiple.output.toString(), "KEEP");
  assert.ok(multiple.stderr.includes("maxOutputBytes"), multiple.stderr);
});
