import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg diagnoses an undefined filter device before touching output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // Recorded FFmpeg 7.0.2-static input: two 8x8 YUV420P frames.
  const input = Uint8Array.from({ length: 192 }, (_, index) => index);
  const sentinel = new TextEncoder().encode("keep");
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/existing", sentinel);

  for (const output of ["/out", "/existing", "pipe:1"]) {
    let stderr = "", checks = 0, reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-y", "-filter_hw_device", "missing", "-f", "rawvideo", "-video_size", "8x8",
        "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in", "-f", "rawvideo", output],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 234, stderr);
    // Exclude the build banner; these diagnostic lines are stable in the recording.
    assert.ok(stderr.endsWith("Invalid filter device missing.\n" +
      "Failed to set value 'missing' for option 'filter_hw_device': Invalid argument\n" +
      "Error parsing global options: Invalid argument\n"), stderr);
    await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(fs, "/existing"), sentinel);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  }
});
