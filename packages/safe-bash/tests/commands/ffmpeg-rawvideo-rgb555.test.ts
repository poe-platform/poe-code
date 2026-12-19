import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { chunks, fixture, run } from "./helpers.js";

// FFmpeg pixdesc.c: each color occupies five bits; bit 15 is padding, not alpha.
// Three 4x2 frames exercise distinct channels and both values of the padding bit.
const pixels = Array.from({ length: 24 }, (_, i) => [7 * i % 32, 11 * i % 32, 13 * i % 32]);
const rgba = Buffer.from(pixels.flatMap(pixel => [
  ...pixel.map(value => value * 8 + Math.floor(value / 4)), 255
]));

for (const format of ["rgb555le", "rgb555be", "bgr555le", "bgr555be"]) {
  const packed = Buffer.from(pixels.flatMap(([r, g, b]) => {
    const word = format.startsWith("rgb") ? r! * 1024 + g! * 32 + b! : b! * 1024 + g! * 32 + r!;
    return format.endsWith("le") ? [word % 256, Math.floor(word / 256)] : [Math.floor(word / 256), word % 256];
  }));
  const padded = Buffer.from(packed);
  for (let i = 0; i < pixels.length; i += 2) padded[i * 2 + (format.endsWith("le") ? 1 : 0)]! |= 128;

  for (const pipe of [false, true]) {
    test(`bundled ffmpeg supports ${format} through ${pipe ? "13-byte stdin" : "file"}`, async t => {
      const original = Buffer.from(padded);
      const originalRgba = Buffer.from(rgba);
      const fs = await fixture({ "in.raw": padded, "rgba.raw": rgba });
      t.after(() => fs.destroy());
      for (const [filename, bytes, args, target, expected] of [
        ["in.raw", padded, ["-c:v", "copy"], format, padded],
        ["in.raw", padded, ["-vf", "null"], format, padded],
        ["in.raw", padded, ["-vf", "null"], "rgba", rgba],
        // Default conversion dithers; qualify output support separately from exact packing.
        ["rgba.raw", rgba, ["-vf", "null"], format, undefined],
        // Nearest conversion selects upstream's direct RGB bit packing without dithering.
        ["rgba.raw", rgba, ["-vf", "null", "-sws_flags", "neighbor"], format, packed]
      ] as const) {
        const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format",
          filename === "rgba.raw" ? "rgba" : format, "-video_size", "4x2", "-framerate", "4",
          "-i", pipe ? "pipe:0" : filename, ...args, "-fps_mode", "passthrough",
          "-pix_fmt", target, "-f", "rawvideo", "/work/out.raw"], {
          fs, commands: [createFfmpegCommand()], stdin: chunks(pipe ? bytes : "", 13)
        });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/work/out.raw"));
        assert.equal(output.length, expected?.length ?? packed.length);
        if (expected) assert.deepEqual(output, expected, `${filename} → ${target} ${args.join(" ")}`);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), original);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/rgba.raw")), originalRgba);
        assert.deepEqual(padded, original);
        assert.deepEqual(rgba, originalRgba);
      }
    });
  }
}

for (const pipe of [false, true]) {
  test(`bundled ffmpeg keeps RGB555 ${pipe ? "stdin" : "output file"} byte limits`, async t => {
    const input = Buffer.alloc(48);
    const fs = await fixture({ "in.raw": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb555le",
      "-video_size", "4x2", "-framerate", "4", "-i", pipe ? "pipe:0" : "in.raw",
      "-vf", "null", "-pix_fmt", "rgb555le", "-f", "rawvideo", "/work/out.raw"], {
      fs, stdin: chunks(pipe ? input : "", 13),
      commands: [createFfmpegCommand({ limits: pipe ? { maxInputBytes: 47 } : { maxFileBytes: 47 } })]
    });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(pipe ? "input limit exceeded" : "file write limit exceeded"), result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), input);
  });
}
