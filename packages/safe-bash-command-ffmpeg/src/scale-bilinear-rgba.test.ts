import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import references from "./fixtures/scale-bilinear-rgba.json" with { type: "json" };
import colors from "./fixtures/scale-bilinear-colors.json" with { type: "json" };

// FFmpeg 7.0.2 scalar and default CPU recordings agree byte-for-byte.
const input = Buffer.from(Array.from({ length: 2 * 8 * 6 }, (_, i) => {
  const frame = Math.floor(i / 48), x = i % 8, y = Math.floor(i % 48 / 8);
  return [20 + 17 * x + 11 * frame, 30 + 31 * y, 40 + 13 * (x + y), 255];
}).flat());

const cases = [
  ...[...references, { width: 8, height: 6, expectedHex: input.toString("hex") }]
    .map(reference => ({ ...reference, inputWidth: 8, inputHeight: 6, input })),
  // Independent upstream FFmpeg 8.0.1 WASM recordings: asymmetric colors,
  // odd input widths, single-axis scaling, and both strong and mild reductions.
  ...colors.map(({ width, height, outputWidth, outputHeight, expectedHex }) => ({
    width: outputWidth, height: outputHeight, inputWidth: width, inputHeight: height, expectedHex,
    input: Buffer.from(Array.from({ length: width * height * 2 }, (_, i) =>
      [(i * 37) % 256, (i * 61 + 17) % 256, (i * 13 + 97) % 256, 255]).flat())
  }))
];

for (const { width, height, inputWidth, inputHeight, input, expectedHex } of cases) {
  it(`bilinear opaque RGBA ${inputWidth}x${inputHeight} to ${width}x${height} matches recorded native pixels`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${inputWidth}x${inputHeight}`,
        "-framerate", "4", "-i", "/in", "-vf", `scale=${width}:${height}:flags=bilinear`,
        "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/in"), input);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expectedHex, "hex"));
  });
}

for (const format of ["rgb24", "ppm"]) {
  it(`bilinear 16x16 to 8x8 retains native colors in ${format} output`, async () => {
    const reference = cases.find(value => value.inputWidth === 16)!;
    const rgb = (rgba: Buffer) => Buffer.from(rgba.filter((_, i) => i % 4 !== 3));
    const input = rgb(reference.input.subarray(0, 16 * 16 * 4));
    const expected = rgb(Buffer.from(reference.expectedHex, "hex").subarray(0, 8 * 8 * 4));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x16",
        "-i", "/in", "-vf", "scale=8:8:flags=bilinear", "-frames:v", "1", "-pix_fmt", "rgb24",
        "-f", format === "ppm" ? "image2" : "rawvideo", format === "ppm" ? "/out.ppm" : "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync(format === "ppm" ? "/out.ppm" : "/out"),
      format === "ppm" ? Buffer.concat([Buffer.from("P6\n8 8\n255\n"), expected]) : expected);
  });
}

for (const limits of [{ maxPixelsPerFrame: 48 }, { maxOutputBytes: 935 }, { maxMemoryBytes: 1 }]) {
  it(`bilinear ${Object.keys(limits)[0]} rejection preserves the destination`, async () => {
    const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x6",
        "-i", "/in", "-vf", "scale=13:9:flags=bilinear", "-pix_fmt", "rgba", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!));
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
