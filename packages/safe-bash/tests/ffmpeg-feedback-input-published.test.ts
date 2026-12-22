import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2: mirror columns 2–5 on rows 1–4, preserving every other byte.
for (const count of [2, 5]) {
  const input = Uint8Array.from({ length: count * 256 }, (_, i) =>
    (523 * Math.floor(i / 256) + 251 * Math.floor((i % 256) / 16) + 137 * (i % 16) + 57) % 256);
  const expected = input.map((value, i) => {
    const x = i % 16, y = Math.floor((i % 256) / 16);
    return x >= 2 && x <= 5 && y >= 1 && y <= 4 ? input[i - x + 7 - x]! : value;
  });
  for (const label of ["0", "0:v"]) {
    test(`bundled ffmpeg feedback binds [${label}] and preserves all ${count} frames`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      let reserved = 0;
      let peak = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "16x16",
          "-framerate", "4", "-i", "/in", "-filter_complex",
          `[${label}][loop]feedback=x=2:y=1:w=4:h=4[main][crop];[crop]hflip[loop]`,
          "-map", "[main]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: {
          reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          }
        }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/out"), expected);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
      assert.ok(peak > input.length + expected.length, "the runtime must reserve memory");
      assert.equal(reserved, 0);
    });
  }
}
