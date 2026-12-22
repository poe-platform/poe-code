import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/yadif.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string, maxOutputBytes?: number) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: maxOutputBytes === undefined ? {} : { maxOutputBytes } }), {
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
  it(`matches recorded yadif bytes for ${width}x${height}/${frames}`, async () => {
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

it("bounds expanded output before replacing the destination", async () => {
  const { result, stderr, output } = await run(Buffer.alloc(16 * 12 * 4, 73), 16, 12, "yadif=send_field", 16 * 12 * 8 - 1);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(output.toString(), "KEEP");
});
