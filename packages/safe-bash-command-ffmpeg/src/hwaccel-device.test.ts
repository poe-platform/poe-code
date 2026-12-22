import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";

// FFmpeg 7.0.2 accepts an unused device selector and preserves these two YUV420P frames.
for (const maxOutputBytes of [131072, 191]) {
  test(`unused hwaccel_device preserves software video with output limit ${maxOutputBytes}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Uint8Array.from({ length: 192 }, (_, i) => i);
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "", stdoutBytes = 0;
      const result = await createFfmpegCommand({ limits: {
        maxOutputBytes, maxMemoryBytes: 8388608, maxCpuMs: 2000
      } }).execute({
        command: "ffmpeg", args: ["-y", "-hwaccel_device", "0", "-f", "rawvideo",
          "-video_size", "8x8", "-pixel_format", "yuv420p", "-framerate", "2",
          "-i", "/in", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdoutBytes += bytes.length; } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (maxOutputBytes >= input.length) {
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(await readFuseFile(fs, "/out"), input);
      } else {
        assert.notEqual(result.exitCode, 0);
        assert.ok(stderr.includes("Resource limit exceeded for maxOutputBytes"), stderr);
        await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
      }
      assert.equal(stdoutBytes, 0);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    } finally { await fs.destroy(); }
  });
}

test("hwaccel_device requires a selector", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-hwaccel_device"], fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 234, stderr);
    assert.ok(stderr.includes("Missing argument for option 'hwaccel_device'"), stderr);
  } finally { await fs.destroy(); }
});
