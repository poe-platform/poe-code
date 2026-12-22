import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/entropy.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter = "entropy,metadata=mode=print", options?: FfmpegCommandsOptions) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") };
}

// Recorded FFmpeg 7.0.2 output; reconstruct the moving rectangle without retaining a clip fixture.
for (const { width, height, frames, sha256, diagnostics } of cases) {
  it(`matches recorded entropy and unchanged ${width}x${height}/${frames} gray frames`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), sha256);
    const { result, stderr, output } = await run(input, width, height);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.deepEqual(stderr.trimEnd().split("\n"), diagnostics);
  });
}

it("preserves the null control", async () => {
  const input = Buffer.from([0, 16, 17, 255]);
  const { result, output, stderr } = await run(input, 2, 2, "null");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.equal(stderr, "");
});

it("keeps shifted timestamps and upstream metadata on constant and uniform frames", async () => {
  const input = Buffer.concat([Buffer.alloc(256, 200), Buffer.from(Array.from({ length: 256 }, (_, i) => i))]);
  const { result, output, stderr } = await run(input, 16, 16, "setpts=PTS+4,metadata=add:key=origin:value=test,entropy,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.equal(stderr, "frame:0    pts:4       pts_time:1\norigin=test\nlavfi.entropy.entropy.normal.Y=0.000000\nlavfi.entropy.normalized_entropy.normal.Y=0.000000\n" +
    "frame:1    pts:5       pts_time:1.25\norigin=test\nlavfi.entropy.entropy.normal.Y=8.000000\nlavfi.entropy.normalized_entropy.normal.Y=1.000000\n");
});

it("remains lazy through infinite replay and downstream trim", async () => {
  const input = Buffer.from([0, 0, 255, 255]);
  const { result, output, stderr } = await run(input, 2, 2, "loop=loop=-1:size=1,entropy,trim=end_frame=3,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input, input, input]));
  assert.equal(stderr.split("lavfi.entropy.entropy.normal.Y=1.000000").length - 1, 3);
});

it("bounds metadata diagnostics before replacing output", async () => {
  const { result, output, stderr } = await run(Buffer.from([0, 0, 255, 255]), 2, 2, undefined, { limits: { maxOutputBytes: 64 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(output.toString(), "KEEP");
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
});

for (const mode of ["normal", "0", "mode=normal", "mode=0"]) {
  it(`accepts explicit normal mode ${mode}`, async () => {
    const { result, stderr } = await run(Buffer.from([0, 0, 255, 255]), 2, 2, `entropy=${mode},metadata=print`);
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(stderr.includes("lavfi.entropy.entropy.normal.Y=1.000000\n"), stderr);
  });
}

it("rejects unsupported options before replacing output", async () => {
  for (const option of ["mode=2", "unknown=1", "normal:normal"]) {
    const { result, output, stderr } = await run(Buffer.alloc(4), 2, 2, `entropy=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.equal(output.toString(), "KEEP");
    assert.ok(stderr.includes("entropy: supported modes are normal and diff"), stderr);
  }
});

it("counts diagnostics cumulatively across frames", async () => {
  const input = Buffer.alloc(8);
  const single = await run(input.subarray(0, 4), 2, 2, undefined, { limits: { maxOutputBytes: 160 } });
  assert.equal(single.result.exitCode, 0, single.stderr);
  const multiple = await run(input, 2, 2, undefined, { limits: { maxOutputBytes: 160 } });
  assert.notEqual(multiple.result.exitCode, 0);
  assert.equal(multiple.output.toString(), "KEEP");
  assert.ok(multiple.stderr.includes("maxOutputBytes"), multiple.stderr);
});

for (const mode of ["diff", "1"]) {
  it(`accepts positional diff mode ${mode} and preserves upstream metadata and timestamps`, async () => {
    const input = Buffer.from([0, 0, 255, 255]);
    const { result, output, stderr } = await run(input, 2, 2,
      `setpts=PTS+4,metadata=add:key=origin:value=test,entropy=${mode},metadata=print`);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.equal(stderr, "frame:0    pts:4       pts_time:1\norigin=test\nlavfi.entropy.entropy.diff.Y=1.000000\nlavfi.entropy.normalized_entropy.diff.Y=0.125000\n");
  });
}

it("skips equal adjacent histogram counts in diff mode", async () => {
  const input = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  const { result, output, stderr } = await run(input, 16, 16, "entropy=mode=diff,metadata=print");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.equal(stderr, "frame:0    pts:0       pts_time:0\nlavfi.entropy.entropy.diff.Y=0.000000\nlavfi.entropy.normalized_entropy.diff.Y=0.000000\n");
});
