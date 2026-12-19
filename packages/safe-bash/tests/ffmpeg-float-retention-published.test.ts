import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import exrFixtures from "./fixtures/ffmpeg-float-exr.json" with { type: "json" };
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg null and rawvideo encoding retain same-format native float planes exactly.
const values = [0, 0.125, 0.25, 0.5, 0.75, 1, -0, -0.25, 1.5];
for (const [format, channels] of [["grayf32le", 1], ["gbrpf32le", 3], ["gbrapf32le", 4]] as const) {
  const input = Buffer.alloc(3 * 6 * channels * 4);
  for (let frame = 0; frame < 3; frame++) {
    for (let channel = 0; channel < channels; channel++) {
      for (let pixel = 0; pixel < 6; pixel++) {
        input.writeFloatLE(values[(pixel + channel * 2 + frame * 3) % values.length]!,
          ((frame * channels + channel) * 6 + pixel) * 4);
      }
    }
  }

  for (const source of ["/in.raw", "pipe:0"]) {
    for (const copy of [false, true]) {
      it(`bundled ffmpeg preserves ${format} through ${copy ? "copy" : "null"} from ${source}`, async () => {
        await run(input, ["-f", "rawvideo", "-pixel_format", format, "-video_size", "3x2", "-framerate", "4"],
          source, copy ? ["-c:v", "copy"] : ["-vf", "null"], format, input);
      });
    }
  }
}

async function run(input: Buffer, inputArgs: string[], source: string, outputArgs: string[], format: string, expected: Buffer) {
  const fs = createMemoryFuseFileSystem();
  const original = Buffer.from(input);
  const errors: Uint8Array[] = [];
  const output: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const result = await createFfmpegCommand().execute({
      args: ["-v", "error", ...inputArgs, "-i", source, ...outputArgs,
        "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "pipe:1"],
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {
        for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
      })(),
      stdout: { async write(bytes) { output.push(bytes.slice()); } },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.deepEqual(Buffer.concat(output), expected, Buffer.concat(errors).toString());
    assert.deepEqual(input, original);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
  } finally {
    await fs.destroy();
  }
}

// OpenEXR v2 uncompressed 3x2 scanlines packed independently from the format spec.
// Plane samples are (pixel + 2 * plane) % 9 / 8 in G/B/R/(A) or Y order.
// FFmpeg n8.0.1 libavcodec/exr.c retains half samples as f16, float samples as f32;
// matching that decoded format tests null retention without introducing swscale.
for (const fixture of exrFixtures) {
  it(`bundled ffmpeg retains ${fixture.name} EXR samples as ${fixture.format}`, async () => {
    await run(Buffer.from(fixture.input, "hex"), ["-f", "image2pipe", "-c:v", "exr"], "/in.raw", ["-vf", "null"],
      fixture.format, Buffer.from(fixture.output, "hex"));
  });
}

for (const [format, channels] of [["rgb24", 3], ["rgba", 4], ["rgb48le", 6]] as const) {
  it(`bundled ffmpeg retains neighboring ${format} null control bytes`, async () => {
    const input = Buffer.from(Array.from({ length: 3 * 6 * channels }, (_, index) => index * 37 % 256));
    await run(input, ["-f", "rawvideo", "-pixel_format", format, "-video_size", "3x2", "-framerate", "4"],
      "/in.raw", ["-vf", "null"], format, input);
  });
}
