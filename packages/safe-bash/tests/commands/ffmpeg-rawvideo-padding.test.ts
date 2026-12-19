import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { chunks, fixture, run } from "./helpers.js";

// FFmpeg pixdesc.c defines three 8-bit color components, without alpha.
// Three 4x2 frames include distinct channels and nontrivial padding bytes.
const input = Buffer.from(Array.from({ length: 96 }, (_, i) => (37 * i + 11) % 256));
for (const [format, red, green, blue, padding] of [
  ["0rgb", 1, 2, 3, 0], ["rgb0", 0, 1, 2, 3],
  ["0bgr", 3, 2, 1, 0], ["bgr0", 2, 1, 0, 3]
] as const) {
  const rgba = Buffer.from(Array.from({ length: 24 }, (_, i) => [
    input[i * 4 + red]!, input[i * 4 + green]!, input[i * 4 + blue]!, 255
  ]).flat());
  const translucent = rgba.map((value, i) => i % 4 === 3 ? (i * 17) % 256 : value);
  for (const source of ["file", "13-byte stdin"]) {
    test(`bundled ffmpeg preserves ${format} colors and ignores padding through ${source}`, async t => {
      const original = Buffer.from(input);
      const originalRgba = Buffer.from(translucent);
      const fs = await fixture({ "in.raw": input, "rgba.raw": translucent });
      t.after(() => fs.destroy());
      for (const [filename, bytes, args, target] of [
        ["in.raw", input, ["-c:v", "copy"], format],
        ["in.raw", input, ["-vf", "null"], format],
        ["in.raw", input, ["-vf", "null"], "rgba"],
        ["rgba.raw", translucent, ["-vf", "null"], format]
      ] as const) {
        const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format",
          filename === "rgba.raw" ? "rgba" : format, "-video_size", "4x2", "-framerate", "4",
          "-i", source === "file" ? filename : "pipe:0", ...args, "-fps_mode", "passthrough",
          "-pix_fmt", target, "-f", "rawvideo", "/work/out.raw"], {
          fs, commands: [createFfmpegCommand()],
          ...(source === "file" ? {} : { stdin: chunks(bytes, 13) })
        });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/work/out.raw"));
        assert.equal(output.length, input.length);
        if (target === "rgba") assert.deepEqual(output, rgba);
        else if (args[0] === "-c:v") assert.deepEqual(output, input);
        else {
          // Decoded output may choose any padding value; only colors are defined.
          assert.deepEqual(output.filter((_, i) => i % 4 !== padding), input.filter((_, i) => i % 4 !== padding));
        }
        assert.deepEqual(input, original);
        assert.deepEqual(translucent, originalRgba);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), original);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/rgba.raw")), originalRgba);
      }
    });
  }
}

for (const [limit, diagnostic] of [["maxInputBytes", "input limit exceeded"], ["maxFileBytes", "file write limit exceeded"]] as const) {
  test(`bundled ffmpeg keeps ${limit} for padding-byte rawvideo`, async t => {
    const fs = await fixture();
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", "0rgb",
      "-video_size", "4x2", "-framerate", "4", "-i", "pipe:0", "-vf", "null",
      "-fps_mode", "passthrough", "-pix_fmt", "0rgb", "-f", "rawvideo", "/work/out.raw"], {
      fs, stdin: chunks(input, 13), commands: [createFfmpegCommand({ limits: { [limit]: input.length - 1 } })]
    });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
  });
}
