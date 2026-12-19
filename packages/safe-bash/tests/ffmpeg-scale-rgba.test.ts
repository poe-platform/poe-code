import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 libswscale input.c / swscale.c / output.c: packed alpha
// expands to 14 bits, then rounds back to 8. RGB never passes through alpha.
const cases = [64, 128, 255].map(alpha => ({
  name: `uniform alpha ${alpha}`,
  input: Buffer.from([20, 60, 100, alpha]),
  expected: Buffer.from([20, 60, 100, alpha === 128 ? 129 : alpha])
}));

// Compact samples from the independent n7.0.2 RGB matrix/alpha reference.
// Include colored transparent pixels, rounding boundaries, and opaque controls.
cases.push({
  name: "mixed colors and alpha",
  input: Buffer.from([
    20, 60, 100, 0, 240, 30, 50, 1, 30, 80, 250, 64, 30, 210, 80, 127,
    90, 30, 10, 128, 1, 2, 3, 192, 255, 255, 255, 254, 0, 0, 0, 255
  ]),
  expected: Buffer.from([
    20, 60, 100, 0, 240, 30, 50, 1, 30, 80, 250, 64, 30, 210, 80, 127,
    90, 30, 10, 129, 1, 2, 3, 193, 255, 255, 255, 255, 0, 0, 0, 255
  ])
});

for (const { name, input: palette, expected: scaledPalette } of cases) {
  it(`bundled ffmpeg neighbor scaling matches native RGBA samples: ${name}`, async () => {
    // Two 4x4 frames. The mixed frame reverses its palette in frame 2.
    const pixels = Array.from({ length: 32 }, (_, i) =>
      (i < 16 ? i : 31 - i) % (palette.length / 4));
    const input = Buffer.concat(pixels.map(i => palette.subarray(i * 4, i * 4 + 4)));
    // Source-qualified 4x4 -> 8x6 point coordinates, independent of the command.
    const expected = Buffer.concat([0, 1].flatMap(frame => [0, 1, 1, 2, 3, 3].flatMap(y =>
      [0, 0, 1, 1, 2, 2, 3, 3].map(x => {
        const i = pixels[frame * 16 + y * 4 + x]!;
        return scaledPalette.subarray(i * 4, i * 4 + 4);
      }))));
    const fs = createMemoryFuseFileSystem();
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in.raw", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
          "-video_size", "4x4", "-framerate", "4", "-i", "/in.raw",
          "-vf", "scale=8:6:flags=neighbor", "-fps_mode", "passthrough",
          "-pix_fmt", "rgba", "-f", "rawvideo", "/out.raw"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    } finally {
      await fs.destroy();
    }
  });
}
