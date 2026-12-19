import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled setpts accepts wall-clock symbols without changing PTS", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.from({ length: 6 * 32 * 32 }, (_, index) =>
    (Math.floor(index / (32 * 32)) * 31 + index % 251) % 256);
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "32x32",
        "-framerate", "4", "-i", "/in",
        "-vf", "setpts=expr='PTS+0*(RTCTIME-RTCSTART)',select='eq(t,n/4)'",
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
