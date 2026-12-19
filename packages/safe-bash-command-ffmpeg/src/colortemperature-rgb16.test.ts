import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./colortemperature-rgb16-reference.json" with { type: "json" };

// Recorded with independent @ffmpeg/core 0.12.10 (FFmpeg 5.1.4) WASM.
// Three 3x2 frames contain low bits in RGB and alpha.
function encode(hex: string, format: string): Buffer {
  let bytes = Buffer.from(hex, "hex");
  if (format.startsWith("rgb48")) {
    bytes = Buffer.concat(Array.from({ length: bytes.length / 8 }, (_, pixel) => bytes.subarray(pixel * 8, pixel * 8 + 6)));
  }
  return format.endsWith("be") ? bytes.swap16() : bytes;
}

async function render(input: Buffer, format: string, filter: string, ppm = false) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", ...(ppm ? ["-f", "image2pipe", "-c:v", "ppm"] :
      ["-f", "rawvideo", "-pixel_format", format, "-video_size", "3x2", "-framerate", "4"]),
    "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return volume.readFileSync("/out");
}

const cases = [
  ["null", reference.source],
  ["colortemperature=mix=0", reference.source],
  ["colortemperature=3200", reference.warm],
  ["colortemperature=9500:mix=0.6:pl=0.4", reference.cool]
] as const;

for (const format of ["rgb48le", "rgb48be", "rgba64le", "rgba64be"]) {
  for (const [filter, expected] of cases) {
    it(`preserves three ${format} frames and alpha through ${filter}`, async () => {
      assert.deepEqual(await render(encode(reference.source, format), format, filter), encode(expected, format));
    });
  }
  it(`retains ${format} samples across active, identity and disabled filters`, async () => {
    assert.deepEqual(await render(encode(reference.source, format), format,
      "colortemperature=3200,colortemperature=mix=0,colortemperature=9500:enable=0"), encode(reference.warm, format));
  });
}

for (const [filter, expected] of cases) {
  it(`retains PPM16 samples through ${filter} into rawvideo`, async () => {
    const input = Buffer.concat([Buffer.from("P6\n3 2\n65535\n"), encode(reference.source, "rgb48be").subarray(0, 36)]);
    assert.deepEqual(await render(input, "rgb48le", filter, true), encode(expected, "rgb48le").subarray(0, 36));
  });
}
