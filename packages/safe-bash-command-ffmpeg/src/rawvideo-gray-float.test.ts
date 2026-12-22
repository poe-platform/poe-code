import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const ramp = [0, 1, 15, 16, 17, 20, 32, 64, 100, 127, 128, 200, 234, 235, 240, 255];
// FFmpeg 7.0.2 recordings agree byte-for-byte with scalar and 16-thread runs.
const expected8 = Buffer.from("000000008180803bf2f0703d8180803d8988883da1a0a03d8180003e8180803ecac8c83e00fffe3e8180003fcac8483fecea6a3fedeb6b3ff2f0703f0000803f", "hex");
const expectedHigh = Buffer.from("8008803d87e8863de710e73deef0ed3df5d0f43d85b4043eaeec2d3e8eea8d3eccbccb3efa1afa3efcd2fb3ebcbb3b3fd9ed583fdac9593fde145e3febf56a3f", "hex");

async function run(format: string, depth: number, size: number, maxOutputBytes = size * size * 8) {
  const bytes = depth === 8 ? 1 : 2;
  const input = Buffer.alloc(size * size * bytes * 2);
  for (let frame = 0; frame < 2; frame++) for (let pixel = 0; pixel < size * size; pixel++) {
    const value = ramp[(pixel + frame) % ramp.length]! * 2 ** (depth - 8);
    const offset = (frame * size * size + pixel) * bytes;
    if (bytes === 1) input[offset] = value;
    else if (format === "gray16be") input.writeUInt16BE(value, offset);
    else input.writeUInt16LE(value, offset);
  }
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", `${size}x${size}`, "-framerate", "4", "-color_range", "pc", "-i", "/in",
      "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", "grayf32le", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const [format, depth] of [["gray", 8], ["gray8", 8], ["gray10le", 10], ["gray16le", 16], ["gray16be", 16]] as const) {
  for (const size of [8, 16]) {
    it(`converts two ${size}x${size} ${format} frames directly to float gray`, async () => {
      const result = await run(format, depth, size);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const frame = Buffer.concat(Array.from({ length: size * size / ramp.length }, () => depth === 8 ? expected8 : expectedHigh));
      assert.deepEqual(result.output, Buffer.concat([frame, frame.subarray(4), frame.subarray(0, 4)]));
    });
  }
  it(`admits cumulative ${format} float output before replacing the destination`, async () => {
    const result = await run(format, depth, 8, 511);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /maxOutputBytes/);
    assert.equal(result.output.toString(), "KEEP");
  });
}
