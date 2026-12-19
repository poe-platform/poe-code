import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const start of [0, 2, -2]) {
  test(`bundled setpts retains the first input time in T_CHANGE (${start}s)`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Uint8Array.from({ length: 6 * 32 * 32 }, (_, index) =>
      (Math.floor(index / (32 * 32)) * 31 + index % 251) % 256);
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      // Without expression commands, FFmpeg 7 keeps T_CHANGE at the first frame's time.
      const prefix = start === 0 ? "" : `setpts=PTS+(${start})/TB,`;
      const expectedTime = start === 0 ? "n/4" : `n/4+(${2 * start})`;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "32x32",
          "-framerate", "4", "-i", "/in",
          "-vf", `${prefix}setpts=expr='PTS+T_CHANGE/TB',select='eq(t,${expectedTime})'`,
          "-vsync", "0", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/out"), input);
    } finally {
      await fs.destroy();
    }
  });
}
