import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// FFmpeg pixdesc.c: packed R/G/B/A binary16 words, eight bytes per pixel.
// Exact values 0, 1/8, 1/4, 1/2, 3/4, 1 rotate through three distinct 4x2 frames.
const words = [0x0000, 0x3000, 0x3400, 0x3800, 0x3a00, 0x3c00];
const samples = Array.from({ length: 96 }, (_, index) => words[(Math.floor(index / 4) + index % 4) % words.length]!);
const frames = ["rgbaf16le", "rgbaf16be"].map(format => ({
  format,
  bytes: Buffer.from(samples.flatMap(word => format.endsWith("le") ? [word & 255, word >> 8] : [word >> 8, word & 255]))
}));

for (const { format, bytes } of frames) {
  for (const source of ["/work/in.raw", "pipe:0"]) {
    test(`bundled ffmpeg retains ${format} half-float samples from ${source}`, async t => {
      const original = Buffer.from(bytes);
      const fs = await fixture({ "in.raw": bytes });
      t.after(() => fs.destroy());
      for (const args of [["-c:v", "copy"], ["-vf", "null"]]) {
        const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "4x2", "-framerate", "4", "-i", source, ...args, "-fps_mode", "passthrough",
          "-pix_fmt", format, "-f", "rawvideo", "/work/out.raw"], {
          fs, commands: [createFfmpegCommand()],
          stdin: (async function* () {
            if (source === "pipe:0") for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          })()
        });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/out.raw")), original);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), original);
        assert.deepEqual(bytes, original);
      }
    });
  }
}

const rgbaValues = [0, 32, 64, 128, 192, 255];
const rgba = Buffer.from(samples.map(word => rgbaValues[words.indexOf(word)]!));
for (const { format, bytes } of frames) {
  test(`bundled ffmpeg decodes ${format} color and alpha independently`, async t => {
    const fs = await fixture({ "in.raw": bytes });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "4x2", "-framerate", "4", "-i", "in.raw", "-vf", "null", "-fps_mode", "passthrough",
      "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"], { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, rgba);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), bytes);
  });
}

for (const [limit, diagnostic] of [["maxInputBytes", "input limit exceeded"], ["maxFileBytes", "file write limit exceeded"]] as const) {
  test(`bundled half-float rawvideo retains ${limit}`, async t => {
    const { format, bytes } = frames[0]!;
    const fs = await fixture({ "in.raw": bytes });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "4x2", "-framerate", "4", "-i", limit === "maxInputBytes" ? "pipe:0" : "in.raw",
      "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/work/out.raw"], {
      fs, stdin: bytes, commands: [createFfmpegCommand({ limits: { [limit]: bytes.length - 1 } })]
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), bytes);
  });
}
