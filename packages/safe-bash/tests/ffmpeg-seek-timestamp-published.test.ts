import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const setting of ["0", "1"]) {
  test(`bundled ffmpeg accepts -seek_timestamp ${setting} for zero-origin rawvideo`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    // Compact input and exact output recorded from FFmpeg 7.0.2-static.
    const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      ...createCommandArguments(["-y", "-seek_timestamp", setting, "-ss", "0.5", "-f", "rawvideo",
        "-video_size", "8x8", "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in",
        "-frames:v", "1", "-f", "rawvideo", "/out"]),
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), input.subarray(96));
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
  });
}
