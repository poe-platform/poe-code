import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// FFmpeg pixdesc.c: packed ARGB and ABGR have alpha at byte zero.
// Three distinct 4x2 frames include transparent, opaque and fractional alpha.
const pixels = Array.from({ length: 24 }, (_, index) => [
  (37 + index * 11) % 256, (61 + index * 17) % 256, (93 + index * 23) % 256,
  [131, 0, 1, 127, 128, 254, 255, 63][index % 8]!
]);
const rgba = Buffer.from(pixels.flat());

for (const [format, input] of [
  ["argb", Buffer.from(pixels.flatMap(([r, g, b, a]) => [a!, r!, g!, b!]))],
  ["abgr", Buffer.from(pixels.flatMap(([r, g, b, a]) => [a!, b!, g!, r!]))]
] as const) {
  for (const source of ["/work/in.raw", "pipe:0"]) {
    test(`bundled ffmpeg preserves ${format} channels and alpha through ${source}`, async t => {
      const original = Buffer.from(input), originalRgba = Buffer.from(rgba);
      const fs = await fixture({ "in.raw": input, "rgba.raw": rgba });
      t.after(() => fs.destroy());
      for (const [filename, bytes, args, target, expected] of [
        ["/work/in.raw", input, ["-c:v", "copy"], format, input],
        ["/work/in.raw", input, ["-vf", "null"], format, input],
        ["/work/in.raw", input, ["-vf", "null"], "rgba", rgba],
        ["/work/rgba.raw", rgba, ["-vf", "null"], format, input]
      ] as const) {
        const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format",
          filename === "/work/rgba.raw" ? "rgba" : format, "-video_size", "4x2", "-framerate", "4",
          "-i", source === "pipe:0" ? source : filename, ...args, "-fps_mode", "passthrough",
          "-pix_fmt", target, "-f", "rawvideo", "/work/out.raw"], {
          fs, commands: [createFfmpegCommand()],
          stdin: (async function* () {
            if (source === "pipe:0") {
              for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
            }
          })()
        });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/out.raw")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), original);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/rgba.raw")), originalRgba);
        assert.deepEqual(rgba, originalRgba);
        assert.deepEqual(input, original);
      }
    });
  }
}

for (const [format, input, expected] of [
  ["rgba", rgba, rgba],
  ["bgra", Buffer.from(pixels.flatMap(([r, g, b, a]) => [b!, g!, r!, a!])), rgba],
  ["rgb24", Buffer.from(pixels.flatMap(([r, g, b]) => [r!, g!, b!])),
    Buffer.from(pixels.flatMap(([r, g, b]) => [r!, g!, b!, 255]))]
] as const) {
  test(`bundled ffmpeg keeps ${format} rawvideo input compatible`, async t => {
    const fs = await fixture({ "in.raw": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "4x2", "-framerate", "4", "-i", "in.raw", "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-f", "rawvideo", "pipe:1"], {
      fs, commands: [createFfmpegCommand()]
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.stdoutBytes, expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), input);
  });
}
