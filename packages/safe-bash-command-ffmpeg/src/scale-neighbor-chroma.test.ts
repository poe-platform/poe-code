import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/scale-neighbor-chroma.json" with { type: "json" };

// Independent FFmpeg 5.1.4 WASM recordings, also qualified against the
// libswscale n7.0.2 integer conversion. Two asymmetric frames at 4 fps.
const rgb = Buffer.from("0061c22586e74aab0c6fd03194f556b91a7bde3fa00364c52889ea4dae0f72d33497f859bc1d7ee142a30667c82b8ced3596f75abb1c7fe041a40566c92a8bee4fb01374d53899fa5dbe1f82e344a70869cc2d8ef152b31677d83b9cfd60c122", "hex");
const expected = Buffer.from("6e4f305d3e9fe142a32b8cedee4fb03899fa7051b251b293", "hex");

async function scale(input: Buffer, format: string, width: number, height: number, outputWidth: number, outputHeight: number) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in",
      "-vf", `scale=${outputWidth}:${outputHeight}:flags=neighbor`,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return volume.readFileSync("/out");
}

for (const format of ["rgb24", "bgr24", "rgba", "bgra"]) {
  it(`neighbor 4x4 to 2x2 averages input chroma independently of ${format} luma`, async () => {
    const pack = (bytes: Buffer) => Buffer.from(
      Array.from({ length: bytes.length / 3 }, (_, i) => {
        const pixel = [...bytes.subarray(i * 3, i * 3 + 3)];
        if (format === "bgr24" || format === "bgra") pixel.reverse();
        return format.endsWith("24") ? pixel : [...pixel, 255];
      }).flat());
    const input = pack(rgb);
    assert.deepEqual(await scale(input, format, 4, 4, 2, 2), pack(expected));
  });
}

// Recorded independently with upstream FFmpeg 8.0.1 WASM. Odd input widths
// disable chroma halving; identity, enlargement and mild reduction retain RGB.
for (const { width, height, outputWidth, outputHeight, format, expectedHex } of references) {
  it(`neighbor ${format} ${width}x${height} to ${outputWidth}x${outputHeight} matches recorded colors and alpha`, async () => {
    const input = Buffer.from(Array.from({ length: width * height * 2 }, (_, i) => {
      const rgb = [0, 97, 194].map(value => (i % (width * height) * 37 + Math.floor(i / (width * height)) * 53 + value) % 256);
      return format === "rgba" ? [...rgb, (i * 37 + 35) % 256] : rgb;
    }).flat());
    assert.deepEqual(await scale(input, format, width, height, outputWidth, outputHeight), Buffer.from(expectedHex, "hex"));
  });
}
