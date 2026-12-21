import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/kerndeint.json" with { type: "json" };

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

// Recorded FFmpeg 7.0.2 digests verify every byte, including the first and last scanlines.
for (const { width, height, frames, filter, inputSha256, outputFrames, outputSha256 } of cases) {
  it(`matches recorded kerndeint bytes for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const { result, stderr, output } = await run(input, width, height, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, width * height * outputFrames);
    assert.equal(output[4 * width + 4], 100);
    assert.equal(createHash("sha256").update(output).digest("hex"), outputSha256);
    for (let n = 0; n < frames; n++) for (let y = 1; y < height; y += 2) {
      const start = n * width * height + y * width;
      assert.deepEqual(output.subarray(start, start + width), input.subarray(start, start + width));
    }
  });
}

it("preserves the null control", async () => {
  const input = Buffer.from(Array.from({ length: 32 * 32 * 4 }, (_, n) => n % 256));
  const { result, stderr, output } = await run(input, 32, 32, "null");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
});

it("copies boundary field rows and preserves timestamps with either order", async () => {
  const input = Buffer.from(Array.from({ length: 12 }, (_, y) => y * 20));
  for (const order of [0, 1]) {
    const { result, stderr, output } = await run(input, 1, 12, `kerndeint=0:0:${order},showinfo`);
    assert.equal(result.exitCode, 0, stderr);
    const expected = order === 0
      ? [20, 20, 60, 60, 80, 100, 120, 140, 180, 180, 220, 220]
      : [0, 0, 40, 40, 80, 100, 120, 140, 160, 160, 200, 200];
    assert.deepEqual(output, Buffer.from(expected));
    assert.ok(stderr.includes("config in time_base: 1/4, frame_rate: 4/1"), stderr);
    assert.ok(stderr.includes("pts_time:0 duration:1 duration_time:0.25"), stderr);
    assert.ok(stderr.includes("i:P"), stderr);
  }
});

it("uses threshold motion detection and maps only interpolated interior pixels", async () => {
  const frame = Buffer.alloc(12, 80);
  frame[4] = 200;
  const input = Buffer.concat([frame, frame, frame]);
  for (const filter of ["kerndeint", "kerndeint=10:0:0:0:0", "kerndeint=thresh=255"]) {
    const { result, stderr, output } = await run(input, 1, 12, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output[4], 80);
    assert.equal(output[16], 200);
    assert.equal(output[28], 200);
  }
  const { result, stderr, output } = await run(input, 1, 12, "kerndeint=thresh=10:map=true");
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(output[0], 80);
  assert.equal(output[4], 255);
  assert.equal(output[5], 80);
  assert.equal(output[16], 200);
});

it("rejects unsupported kerndeint options without replacing output", async () => {
  for (const argument of ["thresh=-1", "thresh=256", "thresh=bad", "map=2", "order=-1",
    "sharp=1", "twoway=1", "unknown=1", "0:0:0:0:0:extra"]) {
    const { result, stderr, output } = await run(Buffer.alloc(16), 4, 4, `kerndeint=${argument}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("kerndeint"), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});
