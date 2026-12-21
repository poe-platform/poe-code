import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/siti.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter = "siti=print_summary=1", options?: FfmpegCommandsOptions, logLevel = "info") {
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

// Recorded FFmpeg 7.0.2 summaries, excluding its empty graph initialization.
for (const { width, height, frames, sha256, summary } of cases) {
  it(`matches native SITI and every output byte for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, `[siti] ${summary}`);
  });
}

it("keeps timestamps and upstream metadata with summary disabled by default", async () => {
  const input = Buffer.concat([Buffer.alloc(16), Buffer.alloc(16, 200)]);
  const { result, stderr, output } = await run(input, 4, 4, "setpts=PTS+4,metadata=add:key=origin:value=test,siti,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.equal(stderr, "frame:0    pts:4       pts_time:1\norigin=test\nlavfi.siti.si=0.00\nlavfi.siti.ti=0.00\n" +
    "frame:1    pts:5       pts_time:1.25\norigin=test\nlavfi.siti.si=0.00\nlavfi.siti.ti=0.00\n");
});

it("honors log level and explicit summary suppression", async () => {
  for (const [filter, logLevel] of [["siti=print_summary=0", "info"], ["siti=1", "error"], ["null", "info"]]) {
    const input = Buffer.alloc(16, 80);
    const { result, stderr, output } = await run(input, 4, 4, filter, undefined, logLevel);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, "");
  }
});

it("summarizes only demanded frames through infinite replay and trim", async () => {
  const input = Buffer.alloc(16, 200);
  const { result, stderr, output } = await run(input, 4, 4, "loop=loop=-1:size=1,siti=1,trim=end_frame=3");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input, input, input]));
  // trim consumes the first excluded frame before closing its upstream iterator.
  assert.ok(stderr.includes("Total frames: 4\n"), stderr);
  assert.ok(!stderr.includes("nan"), stderr);
});

it("bounds diagnostics before replacing output", async () => {
  const { result, output, stderr } = await run(Buffer.alloc(16), 4, 4, undefined, { limits: { maxOutputBytes: 128 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(output.toString(), "KEEP");
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
});

it("rejects invalid options without replacing output", async () => {
  for (const filter of ["siti=print_summary=2", "siti=unknown=1", "siti=1:0"]) {
    const { result, output, stderr } = await run(Buffer.alloc(16), 4, 4, filter);
    assert.notEqual(result.exitCode, 0, stderr);
    assert.equal(output.toString(), "KEEP");
  }
});
