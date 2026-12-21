import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/detelecine.json" with { type: "json" };
import fields from "./fixtures/detelecine-fields.json" with { type: "json" };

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
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// FFmpeg 7.0.2 recordings qualify admission and counts only.
for (const { width, height, frames, filter, inputSha256, outputFrames } of cases) {
  it(`matches recorded detelecine frame counts for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const { result, stderr, output } = await run(input, width, height, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, width * height * outputFrames);
    assert.deepEqual(output, input);
  });
}


// Recorded with FFmpeg 7.0.2 and an identity LUT after detelecine. The LUT
// takes ownership before FFmpeg reuses its output slots for subsequent frames.
for (const { filter, output: expected } of fields) {
  it(`matches recorded field selection for ${filter}`, async () => {
    const { result, stderr, output } = await run(Buffer.from(Array.from({ length: 16 }, (_, n) => n)), 1, 2, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, Buffer.from(expected));
  });
}

it("preserves the null control and the 22 pattern pixels", async () => {
  const input = Buffer.from(Array.from({ length: 256 }, (_, n) => n));
  for (const filter of ["null", "detelecine=pattern=22", "detelecine=bottom:22:0"]) {
    const { result, stderr, output } = await run(input, 8, 8, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  }
});

it("sets the inverse cadence rate and timestamps", async () => {
  const { result, stderr } = await run(Buffer.from(Array.from({ length: 16 }, (_, n) => n)), 1, 2, "detelecine,showinfo");
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(stderr.includes("config in time_base: 5/16, frame_rate: 16/5"), stderr);
  for (const time of [0, 0.3125, 0.625, 0.9375, 1.25, 1.5625]) {
    assert.ok(stderr.includes(`pts_time:${time} duration:1 duration_time:0.3125`), stderr);
  }
});

it("rejects invalid options before replacing output", async () => {
  for (const argument of ["pattern=", "pattern=000", "pattern=2x", "pattern=-2", "first_field=sideways",
    "start_frame=-1", "start_frame=14", "start_frame=5", "start_frame=1.5", "unknown=1", "top:23:0:extra", "enable=1"]) {
    const { result, stderr, output } = await run(Buffer.alloc(16), 2, 2, `detelecine=${argument}`);
    assert.notEqual(result.exitCode, 0, argument);
    assert.ok(stderr.includes("detelecine"), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});
