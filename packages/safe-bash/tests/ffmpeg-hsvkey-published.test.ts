import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled hsvkey replaces YUVA8 alpha using value distance and preserves YUV", async t => {
  const width = 8, height = 6, frames = 4;
  const size = width * height;
  const input = Buffer.alloc(size * 4 * frames);
  const expected = Buffer.alloc(input.length);
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * size * 4;
    for (let pixel = 0; pixel < size; pixel++) {
      const x = pixel % width, y = Math.floor(pixel / width);
      input[start + pixel] = (13 * x + 29 * y + 37 * frame) % 256;
      input[start + size + pixel] = input[start + 2 * size + pixel] = [128, 0, 255, 128][frame]!;
      input[start + 3 * size + pixel] = (31 * x + 11 * y + 47 * frame) % 256;
    }
    expected.set(input.subarray(start, start + 3 * size), start);
    for (let pixel = 0; pixel < size; pixel++) {
      // FFmpeg 7.0.2 agrees with this integer form of (5/4)*(Y/255 - 0.5)^2 < 1/16.
      expected[start + 3 * size + pixel] = 5 * (2 * input[start + pixel]! - 255) ** 2 < 255 ** 2 ? 0 : 255;
    }
  }
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  for (const filter of ["null", "hsvkey=hue=-180:sat=-0.5:val=0.5:similarity=0.25:blend=0"]) {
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
