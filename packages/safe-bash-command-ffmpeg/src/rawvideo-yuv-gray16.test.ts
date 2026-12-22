import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const luma = Buffer.from("00010f1011142040647f80c8eaebf0ff", "hex");
// FFmpeg 7.0.2: identical full-range bytes with scalar, single-thread and 16-thread runs.
const fullRange = "000001010f0f1010111114142020404064647f7f8080c8c8eaeaebebf0f0ffff";
// FFmpeg 7.0.2: YUV and YUVA limited-range expansion, including endpoint rounding.
const limitedRange = "0000000000000001012b04aa12a237e461cf813e8268d63dfdd3fefdfffbfffb";

async function run(format: string, size: number, chroma: readonly number[], outputFormat: string,
  range = "pc", options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const pixels = size * size;
  const chromaSize = pixels / (format === "yuv420p" || format === "yuva420p" ? 4 : format === "yuv422p" ? 2 : 1);
  const input = Buffer.concat([0, 1].map(frame => Buffer.concat([
    Buffer.from(Array.from({ length: pixels }, (_, pixel) => luma[(pixel + frame) % luma.length]!)),
    ...chroma.map(value => Buffer.alloc(chromaSize, value)),
    ...(format.startsWith("yuva") ? [Buffer.alloc(pixels, 255)] : [])
  ])));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", `${size}x${size}`, "-framerate", "4", "-color_range", range, "-i", "/in",
      "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", outputFormat, "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const format of ["yuv444p", "yuv420p", "yuv422p"]) {
  for (const size of [8, 16]) {
    for (const chroma of [[128, 128], [16, 240]]) {
      for (const outputFormat of ["gray16le", "gray16be"]) {
        it(`expands both bytes of full-range ${format} ${size}x${size} ${chroma} to ${outputFormat}`, async () => {
          const result = await run(format, size, chroma, outputFormat);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          assert.equal(result.output.toString("hex"), fullRange.repeat(size * size / 16) +
            (fullRange.slice(4) + fullRange.slice(0, 4)).repeat(size * size / 16));
        });
      }
    }
  }
}

for (const outputFormat of ["gray16le", "gray16be"]) {
  it(`preserves limited-range YUV expansion to ${outputFormat}`, async () => {
    const result = await run("yuv444p", 8, [128, 128], outputFormat, "tv");
    const expected = Buffer.from(limitedRange.repeat(4) +
      (limitedRange.slice(4) + limitedRange.slice(0, 4)).repeat(4), "hex");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, outputFormat === "gray16le" ? expected.swap16() : expected);
  });
}

for (const format of ["yuva420p", "yuva444p"]) {
  for (const size of [8, 16]) {
    for (const chroma of [[128, 128], [16, 240]]) {
      for (const range of ["pc", "tv"]) {
        for (const outputFormat of ["gray16le", "gray16be"]) {
          it(`preserves original ${format} ${size}x${size} ${chroma} ${range} luma in ${outputFormat}`, async () => {
            const result = await run(format, size, chroma, outputFormat, range);
            const ramp = range === "pc" ? fullRange : limitedRange;
            const expected = Buffer.from(ramp.repeat(size * size / 16) +
              (ramp.slice(4) + ramp.slice(0, 4)).repeat(size * size / 16), "hex");
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            assert.deepEqual(result.output, outputFormat === "gray16le" ? expected.swap16() : expected);
          });
        }
      }
    }
  }
}

it("rejects YUVA gray16 output over the byte limit without replacing the destination", async () => {
  const result = await run("yuva420p", 8, [128, 128], "gray16le", "pc", { limits: { maxOutputBytes: 255 } });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});

it("rejects full-range gray16 output over the byte limit without replacing the destination", async () => {
  const result = await run("yuv444p", 8, [128, 128], "gray16le", "pc", { limits: { maxOutputBytes: 255 } });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});
