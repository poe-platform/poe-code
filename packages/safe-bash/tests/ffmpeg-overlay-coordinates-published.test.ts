import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg RGB24 results: three 16x12 main frames and 4x4 overlays
// at 4 fps. Independent row copies reproduce every recorded output byte.
for (const [position, ox, oy] of [
  ["x=2:y=x+1", 2, 3],
  ["x=y:y=2", 2, 2],
  ["x=2:y=2", 2, 2],
  ["x='mod(main_w,10)':y=2", 6, 2],
  ["x='mod(16,10)':y=2", 6, 2],
  ["x=6:y=2", 6, 2]
] as const) {
  it(`bundled overlay evaluates coordinates ${position}`, async () => {
    const main = Buffer.from(Array.from({ length: 16 * 12 * 3 * 3 }, (_, i) => (17 * i + 11) % 256));
    const small = Buffer.from(Array.from({ length: 4 * 4 * 3 * 3 }, (_, i) => (5 * i + 1) % 256));
    const expected = Buffer.from(main);
    for (let frame = 0; frame < 3; frame++) {
      for (let row = 0; row < 4; row++) {
        const source = (frame * 4 * 4 + row * 4) * 3;
        const target = (frame * 16 * 12 + (oy + row) * 16 + ox) * 3;
        expected.set(small.subarray(source, source + 4 * 3), target);
      }
    }
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/small", small);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error",
          "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x12", "-framerate", "4", "-i", "/in",
          "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4", "-framerate", "4", "-i", "/small",
          "-filter_complex", `[0:v][1:v]overlay=${position}:format=rgb[out]`, "-map", "[out]",
          "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/small")), small);
    } finally { await fs.destroy(); }
  });
}
