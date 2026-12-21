import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/vmafmotion.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter = "vmafmotion", options?: FfmpegCommandsOptions, logLevel = "info") {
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

// Recorded FFmpeg 7.0.2 results; hashes verify the compact moving-rectangle recipe.
for (const { width, height, frames, sha256, average } of cases) {
  it(`matches native motion and all output bytes for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, `[vmafmotion] VMAF Motion avg: ${average}\n`);
  });
}

it("preserves upstream metadata and shifted timestamps and reports per-frame motion", async () => {
  const input = Buffer.concat([Buffer.alloc(9), Buffer.alloc(9, 128)]);
  const { result, stderr, output } = await run(input, 3, 3, "setpts=PTS+4,metadata=add:key=origin:value=test,vmafmotion,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.equal(stderr, "frame:0    pts:4       pts_time:1\norigin=test\nlavfi.vmafmotion.score=0.00\n" +
    "frame:1    pts:5       pts_time:1.25\norigin=test\nlavfi.vmafmotion.score=127.98\n[vmafmotion] VMAF Motion avg: 63.992\n");
});

it("honors quiet logging and the null control", async () => {
  for (const [filter, level] of [["vmafmotion", "error"], ["null", "info"]]) {
    const input = Buffer.alloc(9, 80);
    const { result, stderr, output } = await run(input, 3, 3, filter, undefined, level);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, "");
  }
});

it("follows bounded downstream demand through infinite replay", async () => {
  const input = Buffer.alloc(9, 200);
  const { result, stderr, output } = await run(input, 3, 3, "loop=loop=-1:size=1,vmafmotion,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input, input, input]));
  assert.equal(stderr, "[vmafmotion] VMAF Motion avg: 0.000\n");
});

it("bounds the summary before replacing output", async () => {
  const { result, output, stderr } = await run(Buffer.alloc(9), 3, 3, undefined, { limits: { maxOutputBytes: 32 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(output.toString(), "KEEP");
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
});

it("rejects unsupported options and undersized frames explicitly", async () => {
  for (const [width, filter, message] of [[3, "vmafmotion=stats_file=/stats", "unsupported options"], [2, "vmafmotion", "at least 3x3"]] as const) {
    const { result, output, stderr } = await run(Buffer.alloc(width * 3), width, 3, filter);
    assert.notEqual(result.exitCode, 0);
    assert.equal(output.toString(), "KEEP");
    assert.ok(stderr.includes(`vmafmotion: ${message}`), stderr);
  }
});
