import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 pixdesc.c: G, B, R planes, each sample in a 16-bit word.
// Three 4x2 RGB48LE frames toggle red/green/blue with pixel-index bits 0/1/2.
const input = Buffer.from(Array.from({ length: 24 }, (_, pixel) =>
  [0, 1, 2].flatMap(channel => pixel & (1 << channel) ? [255, 255] : [0, 0])).flat());

async function run(format: string, pipe: boolean,
  options: Parameters<typeof createFfmpegCommand>[0] = {}) {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const result = await createFfmpegCommand(options).execute({
      command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "rgb48le",
        "-video_size", "4x2", "-framerate", "4", "-i", pipe ? "pipe:0" : "/in.raw",
        "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: pipe ? (async function* () {
        for (let offset = 0; offset < input.length; offset += 13) yield input.subarray(offset, offset + 13);
      })() : toByteSource(""),
      stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    return { ...result, stderr: Buffer.concat(errors).toString(),
      output: result.exitCode === 0 ? Buffer.from(await readFuseFile(fs, "/out.raw")) : undefined };
  } finally {
    await fs.destroy();
  }
}

for (const depth of [9, 10, 12, 14, 16]) {
  for (const endian of ["le", "be"]) {
    const format = `gbrp${depth}${endian}`;
    for (const pipe of [false, true]) {
      test(`bundled ffmpeg writes three ${format} frames from ${pipe ? "13-byte stdin" : "file"}`, async () => {
        const result = await run(format, pipe);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const output = result.output!;
        assert.equal(output.length, 144);
        const maximum = 2 ** depth - 1;
        for (let frame = 0; frame < 3; frame++) {
          for (const [plane, channel] of [1, 2, 0].entries()) {
            for (let pixel = 0; pixel < 8; pixel++) {
              const offset = frame * 48 + plane * 16 + pixel * 2;
              const sample = endian === "le" ? output.readUInt16LE(offset) : output.readUInt16BE(offset);
              const expected = pixel & (1 << channel) ? maximum : 0;
              assert.ok(sample <= maximum, `${format}: sample ${sample} exceeds ${maximum}`);
              assert.equal(sample, expected,
                `${format} frame ${frame} plane ${plane} pixel ${pixel}: ${sample}, expected ${expected}`);
            }
          }
        }
      });
    }
  }
}

for (const pipe of [false, true]) {
  test(`bundled GBRP10 output retains ${pipe ? "stdin" : "file"} byte limits`, async () => {
    const result = await run("gbrp10le", pipe,
      { limits: pipe ? { maxInputBytes: 143 } : { maxFileBytes: 143 } });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(pipe ? "input limit exceeded" : "file write limit exceeded"), result.stderr);
  });
}
