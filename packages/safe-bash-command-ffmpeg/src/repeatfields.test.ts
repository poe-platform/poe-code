import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/repeatfields.json" with { type: "json" };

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

// Recorded FFmpeg 7.0.2 outputs; digests cover every byte of all three clips.
for (const { width, height, frames, inputSha256, outputFrames, outputSha256 } of cases) {
  it(`matches recorded repeatfields bytes for ${width}x${height}/${frames}`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const { result, stderr, output } = await run(input, width, height, "repeatfields");
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(output.length, width * height * outputFrames);
    assert.equal(createHash("sha256").update(output).digest("hex"), outputSha256);
  });
}

it("preserves the null control and a single frame", async () => {
  const input = Buffer.from([10, 20, 30, 40]);
  for (const filter of ["null", "repeatfields"]) {
    const { result, stderr, output } = await run(input, 2, 2, filter);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  }
});

it("uses previous source rows and preserves frame timestamps", async () => {
  const { result, stderr, output } = await run(Buffer.from([10, 11, 20, 21, 30, 31]), 1, 2, "repeatfields,showinfo");
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.from([10, 11, 10, 21, 20, 31]));
  for (const time of [0, 0.25, 0.5]) assert.ok(stderr.includes(`pts_time:${time}`), stderr);
});

it("rejects unsupported options before replacing output", async () => {
  for (const filter of ["repeatfields=1", "repeatfields=unknown=1", "repeatfields=enable=1"]) {
    const { result, stderr, output } = await run(Buffer.alloc(16), 4, 4, filter);
    assert.notEqual(result.exitCode, 0, filter);
    assert.ok(stderr.includes("repeatfields"), stderr);
    assert.equal(output.toString(), "KEEP");
  }
});
