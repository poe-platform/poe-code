import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const luma = [0, 1, 15, 16, 17, 20, 32, 64, 100, 127, 128, 200, 234, 235, 240, 255];
// Recorded FFmpeg 7.0.2 big-endian ramps; scalar, single-thread and 16-thread agree.
const full10 = "000001000f031004110414052008401064197f1f8020c832ea3aeb3af03cff3f";
const full16 = "000001000f001000110014002000400064007f008000c800ea00eb00f000ff00";
const limited = "0000000000000001012b04aa12a237e461cf813e8268d63dfdd3fefdfffbfffb";

async function run(format: string, depth: number, size: number, chroma: readonly number[], range: string,
  outputFormat: string, options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const pixels = size * size;
  const chromaSize = format.startsWith("yuv420") ? pixels / 4 : pixels;
  const input = Buffer.concat([0, 1].map(frame => {
    const bytes = Buffer.alloc((pixels + chromaSize * 2) * 2);
    for (let pixel = 0; pixel < pixels; pixel++) {
      bytes.writeUInt16LE(luma[(pixel + frame) % luma.length]! << (depth - 8), pixel * 2);
    }
    for (let plane = 0; plane < 2; plane++) {
      for (let pixel = 0; pixel < chromaSize; pixel++) {
        bytes.writeUInt16LE(chroma[plane]! << (depth - 8), (pixels + plane * chromaSize + pixel) * 2);
      }
    }
    return bytes;
  }));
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

for (const depth of [10, 16]) {
  for (const sampling of ["420", "444"]) {
    const format = `yuv${sampling}p${depth}le`;
    for (const size of [8, 16]) {
      for (const chroma of [[128, 128], [16, 240]]) {
        for (const range of ["pc", "tv"]) {
          for (const outputFormat of ["gray16le", "gray16be"]) {
            it(`preserves ${format} ${size}x${size} ${chroma} ${range} luma in ${outputFormat}`, async () => {
              const result = await run(format, depth, size, chroma, range, outputFormat);
              assert.equal(result.exitCode, 0, result.stderr);
              assert.equal(result.stderr, "");
              const ramp = range === "tv" ? limited : depth === 10 ? full10 : full16;
              const expected = Buffer.from(ramp.repeat(size * size / 16) +
                (ramp.slice(4) + ramp.slice(0, 4)).repeat(size * size / 16), "hex");
              assert.deepEqual(result.output, outputFormat === "gray16le" ? expected.swap16() : expected);
            });
          }
        }
      }
    }
  }
}

it("rejects high-depth gray16 output over the byte limit without replacing the destination", async () => {
  const result = await run("yuv420p10le", 10, 8, [128, 128], "pc", "gray16le", { limits: { maxOutputBytes: 255 } });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});
