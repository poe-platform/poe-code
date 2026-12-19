import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// FFmpeg 5.1.4 Wasm: three RGB24 frames, with vibrance applied only to frame 0.
const input = "00478e3c83ca86cd14de256c448bd2b8ff461d64ab59a0e7a3ea31fb428961a8efd51c633a81c876bd04c0074e185fa67ec50cf23980";
const reference = "003cd00078ff65ff00ff029f0080ff97ff00";
// FFmpeg 8 corrected the swapped red/blue default luma coefficients.
const filtered = "0051e6008dff52ef00ff008c0195ff84ff00";

for (const [weights, expected] of [
  ["", filtered],
  [":rlum=0.072186:blum=0.212656", reference]
] as const) {
  test(`bundled ffmpeg applies vibrance only to the first selected frame (${weights || "default weights"})`, async t => {
    const fs = await fixture({ "/in": Buffer.from(input, "hex") });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24",
      "-video_size", "3x2", "-framerate", "4", "-i", "/in",
      "-vf", `vibrance=intensity=0.7${weights}:enable='lt(n,1)'`, "-fps_mode", "passthrough",
      "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    { fs, cwd: "/", commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected + input.slice(36));
    assert.equal(Buffer.from(await readFuseFile(fs, "/in")).toString("hex"), input);
  });
}

for (const format of ["rgb24", "rgba", "gbrp", "gbrap"]) {
  for (const [width, height] of [[3, 2], [7, 3]] as const) {
    test(`bundled ffmpeg preserves inactive vibrance frames and alpha in ${format} ${width}x${height}`, async t => {
      const pack = (hex: string) => {
        const rgb = Buffer.from(hex, "hex");
        const pixels = Array.from({ length: width * height }, (_, i) =>
        [rgb[i % 6 * 3]!, rgb[i % 6 * 3 + 1]!, rgb[i % 6 * 3 + 2]!, i % 6 * 51]);
        return Buffer.from(format.startsWith("gbr")
          ? (format === "gbrap" ? [1, 2, 0, 3] : [1, 2, 0]).flatMap(channel => pixels.map(pixel => pixel[channel]!))
          : pixels.flatMap(pixel => pixel.slice(0, format === "rgba" ? 4 : 3)));
      };
      const original = pack(input.slice(0, 36));
      const adjusted = pack(filtered);
      const bytes = Buffer.concat([original, original, original]);
      const fs = await fixture({ "in.raw": bytes });
      t.after(() => fs.destroy());
      for (const [expression, frames] of [
        ["0", [original, original, original]],
        ["lt(n,1)", [adjusted, original, original]],
        ["mod(n,2)", [original, adjusted, original]]
      ] as const) {
        const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "in.raw",
          "-vf", `vibrance=intensity=0.7:enable='${expression}'`, "-fps_mode", "passthrough",
          "-pix_fmt", format, "-f", "rawvideo", "out.raw"],
        { fs, commands: [createFfmpegCommand()] });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/out.raw")), Buffer.concat(frames), expression);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), bytes);
    });
  }
}

test("bundled ffmpeg evaluates vibrance at incoming timestamps without changing them", async t => {
  const fs = await fixture({ "in.raw": Buffer.from(input, "hex") });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
    "-video_size", "3x2", "-framerate", "4", "-i", "in.raw", "-filter_complex",
    "[0:v]setpts=PTS+8,vibrance=intensity=0.7:enable='lt(t,2.25)',split[raw][crc]",
    "-map", "[raw]", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "out.raw",
    "-map", "[crc]", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "framecrc", "frames.txt"],
  { fs, commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/out.raw")).toString("hex"), filtered + input.slice(36));
  const crc = Buffer.from(await readFuseFile(fs, "/work/frames.txt")).toString();
  assert.ok(crc.includes("#tb 0: 1/4"), crc);
  const rows = crc.trim().split("\n").filter(line => !line.startsWith("#"))
    .map(line => line.split(",").slice(1, 5).map(Number));
  assert.deepEqual(rows, [[8, 8, 1, 18], [9, 9, 1, 18], [10, 10, 1, 18]]);
});
