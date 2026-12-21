import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg's hard luma interval is inclusive: 95..159 for these options.
// It clears matching alpha and retains the original alpha everywhere else.
for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  test(`bundled lumakey retains outside alpha at ${width}x${height}/${frames}`, async t => {
    const size = width * height;
    const input = Buffer.alloc(size * 4 * frames);
    for (let frame = 0; frame < frames; frame++) {
      const offset = frame * size * 4;
      for (let pixel = 0; pixel < size; pixel++) {
        const x = pixel % width, y = Math.floor(pixel / width);
        input[offset + pixel] = (13 * x + 29 * y + 37 * frame) % 256;
        input[offset + size + pixel] = input[offset + 2 * size + pixel] = [128, 0, 255, 128][frame % 4]!;
        input[offset + 3 * size + pixel] = (31 * x + 11 * y + 47 * frame) % 256;
      }
    }
    const expected = Buffer.from(input);
    for (let frame = 0; frame < frames; frame++) {
      const offset = frame * size * 4;
      for (let pixel = 0; pixel < size; pixel++) {
        const luma = input[offset + pixel]!;
        if (luma >= 95 && luma <= 159) expected[offset + 3 * size + pixel] = 0;
      }
    }
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    for (const filter of ["null", "lumakey=threshold=0.5:tolerance=0.125:softness=0"]) {
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), filter === "null" ? input : expected, filter);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    }
  });
}
