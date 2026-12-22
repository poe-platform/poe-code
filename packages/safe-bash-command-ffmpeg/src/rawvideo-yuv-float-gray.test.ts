import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const ramp = [0, 1, 15, 16, 17, 20, 32, 64, 100, 127, 128, 200, 234, 235, 240, 255];
// FFmpeg 7.0.2: identical float bytes at 8/10/16-bit input depth, with
// scalar, single-thread and 16-thread conversion, neutral or colored chroma.
const expected = Buffer.from("000000008000803bf000703d8000803d8800883da000a03d8000003e8000803ec800c83efe00fe3e8000003fc800483fea006a3feb006b3ff000703fff007f3f", "hex");

async function run(format: string, depth: number, size: number, colored: boolean, maxOutputBytes = size * size * 8) {
  const pixels = size * size;
  const chroma = format.includes("444") ? pixels : format.includes("422") ? pixels / 2 : pixels / 4;
  const samples = pixels + chroma * 2 + (format.startsWith("yuva") ? pixels : 0);
  const bytes = depth === 8 ? 1 : 2;
  const input = Buffer.alloc(samples * bytes * 2);
  for (let frame = 0; frame < 2; frame++) for (let sample = 0; sample < samples; sample++) {
    const value = (sample < pixels ? ramp[(sample + frame) % ramp.length]!
      : sample < pixels + chroma ? colored ? 16 : 128
      : sample < pixels + chroma * 2 ? colored ? 240 : 128 : 255) * 2 ** (depth - 8);
    const offset = (frame * samples + sample) * bytes;
    if (bytes === 1) input[offset] = value;
    else input.writeUInt16LE(value, offset);
  }
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes } }), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", `${size}x${size}`, "-framerate", "4", "-color_range", "tv", "-i", "/in",
      "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", "grayf32le", "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const depth of [8, 10, 16]) {
  const formats = depth === 8 ? ["yuv420p", "yuv422p", "yuv444p", "yuva420p", "yuva444p"]
    : [`yuv420p${depth}le`, `yuv444p${depth}le`];
  for (const format of formats) for (const size of [8, 16]) for (const colored of [false, true]) {
    it(`retains limited-range ${format} luma in two ${size}x${size} float frames (colored=${colored})`, async () => {
      const result = await run(format, depth, size, colored);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const frame = Buffer.concat(Array.from({ length: size * size / ramp.length }, () => expected));
      assert.deepEqual(result.output, Buffer.concat([frame, frame.subarray(4), frame.subarray(0, 4)]));
    });
  }
  it(`admits cumulative ${depth}-bit YUV float output before replacing the destination`, async () => {
    const result = await run(formats[0]!, depth, 8, true, 511);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /maxOutputBytes/);
    assert.equal(result.output.toString(), "KEEP");
  });
}
