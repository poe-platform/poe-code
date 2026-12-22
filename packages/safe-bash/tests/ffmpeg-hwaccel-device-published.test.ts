import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output: the unused selector preserves all 192 input bytes.
test("bundled FFmpeg accepts an unused hwaccel_device on software rawvideo", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.from({ length: 192 }, (_, i) => i);
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "", stdoutBytes = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-y", "-hwaccel_device", "0", "-f", "rawvideo",
        "-video_size", "8x8", "-pixel_format", "yuv420p", "-framerate", "2",
        "-i", "/in", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdoutBytes += bytes.length; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdoutBytes, 0);
    assert.deepEqual(await readFuseFile(fs, "/out"), input);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  } finally { await fs.destroy(); }
});
