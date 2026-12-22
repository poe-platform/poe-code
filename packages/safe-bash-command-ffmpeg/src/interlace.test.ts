import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/interlace.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 7.0.2 byte digests, including verification of the input recipe.
for (const { width, height, frames, filter, inputSha256, outputFrames, outputSha256 } of cases) {
  it(`matches every recorded interlace byte for ${width}x${height}/${frames}/${filter}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const { result, stderr, output } = await run(input, width, height, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, width * height * outputFrames);
    assert.equal(createHash("sha256").update(output).digest("hex"), outputSha256);
  });
}

it("preserves the null control and drops an unpaired final frame", async () => {
  const input = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const control = await run(input, 2, 2, "null");
  assert.equal(control.result.exitCode, 0, control.stderr);
  assert.deepEqual(control.output, input);
  for (const [filter, expected] of [
    ["interlace=scan=tff:lowpass=off", [1, 2, 7, 8]],
    ["interlace=bff:off", [5, 6, 3, 4]],
    ["trim=end_frame=1,interlace=lowpass=off", []]
  ] as const) {
    const { result, stderr, output } = await run(input, 2, 2, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(expected));
  }
});

it("reports interlaced field order and paired timestamps downstream", async () => {
  for (const [scan, field] of [["tff", "T"], ["bff", "B"]]) {
    const { result, stderr } = await run(Buffer.alloc(16), 2, 2,
      `interlace=scan=${scan}:lowpass=off,showinfo`);
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(stderr.includes("config in time_base: 1/4, frame_rate: 2/1"), stderr);
    assert.ok(stderr.includes("pts_time:0 duration:2 duration_time:0.5"), stderr);
    assert.ok(stderr.includes("pts_time:0.5 duration:2 duration_time:0.5"), stderr);
    assert.ok(stderr.includes(`i:${field}`), stderr);
  }
});

it("accepts default and named linear filtering for gray frames", async () => {
  const input = Buffer.from([16, 229, 223, 217, 181, 175, 169, 163]);
  for (const filter of ["interlace", "interlace=tff:linear", "interlace=lowpass=1"]) {
    const { result, stderr, output } = await run(input, 1, 4, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from([69, 173, 224, 164]));
  }
});

it("rejects unsupported interlace options without replacing output", async () => {
  for (const argument of ["scan=wrong:lowpass=off", "scan=2:lowpass=off", "lowpass=complex", "lowpass=-1", "unknown=0", "tff:off:extra"]) {
    const { result, stderr, output } = await run(Buffer.alloc(8), 2, 2, `interlace=${argument}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("interlace:"), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});
