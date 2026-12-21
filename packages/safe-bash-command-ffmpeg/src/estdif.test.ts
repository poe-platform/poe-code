import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/estdif.json" with { type: "json" };
import edges from "./fixtures/estdif-edges.json" with { type: "json" };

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

// Recorded FFmpeg 7.0.2 digests verify every byte, including the final buffered frame.
for (const { width, height, frames, filter, inputSha256, outputFrames, outputSha256 } of cases) {
  it(`matches recorded estdif bytes for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const { result, stderr, output } = await run(input, width, height, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, width * height * outputFrames);
    assert.equal(createHash("sha256").update(output).digest("hex"), outputSha256);
    for (let n = 0; n < frames; n++) for (let y = 0; y < height; y += 2) {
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

it("preserves single-frame input, supports shorthand and bypasses progressive frames", async () => {
  const input = Buffer.alloc(4 * 4, 73);
  for (const filter of ["estdif=frame:tff", "estdif=0:1", "estdif=mode=frame:parity=auto",
    "estdif=mode=frame:deint=interlaced"]) {
    const { result, stderr, output } = await run(input, 4, 4, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  }
});

it("reports progressive frames with unchanged timestamps and frame rate", async () => {
  const { result, stderr } = await run(Buffer.alloc(4 * 4 * 4, 73), 4, 4, "estdif=mode=frame,showinfo");
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(stderr.includes("config in time_base: 1/8, frame_rate: 4/1"), stderr);
  for (const time of [0, 0.25, 0.5, 0.75]) {
    assert.ok(stderr.includes(`pts_time:${time} duration:2 duration_time:0.25`), stderr);
  }
  assert.ok(stderr.includes("i:P"), stderr);
});

it("rejects unsupported estdif options without replacing output", async () => {
  for (const argument of ["", "mode=field", "mode=2", "mode=frame:parity=wrong",
    "mode=frame:parity=2", "mode=frame:deint=2", "mode=frame:unknown=1", "0:0:0:extra"]) {
    const { result, stderr, output } = await run(Buffer.alloc(16), 4, 4, `estdif=${argument}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("estdif"), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});

// Recorded upstream FFmpeg WASM 0.0.36: sloped edges, odd height, and both parities.
for (const { width, height, filter, inputHex, outputHex } of edges) {
  it(`matches recorded diagonal edge interpolation for ${filter}`, async () => {
    const { result, stderr, output } = await run(Buffer.from(inputHex, "hex"), width, height, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.toString("hex"), outputHex);
  });
}
