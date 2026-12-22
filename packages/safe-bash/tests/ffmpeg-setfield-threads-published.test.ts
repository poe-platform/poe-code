import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: six unchanged gray frames, each reported as top-field-first.
const input = Buffer.from(Array.from({ length: 16 * 16 * 6 }, (_, i) => {
  const x = i % 16, y = Math.floor(i / 16) % 16, t = Math.floor(i / 256);
  return (13 * x + 29 * y + 37 * t + x * y) % 256;
}));

for (const option of ["", ":threads=1", ":unknown=1", ":threads=-1"]) {
  test(`bundled setfield validates mode=tff${option} and preserves pixels`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf",
          `setfield=mode=tff${option},showinfo=checksum=0`, "-fps_mode", "passthrough",
          "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(reserved, 0);
      if (option === ":unknown=1" || option === ":threads=-1") {
        assert.notEqual(result.exitCode, 0);
        assert.ok(stderr.includes(option === ":unknown=1" ? "Option not found" : "out of range"), stderr);
        return;
      }
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.deepEqual(Array.from(stderr.matchAll(/\bn:\s*(\d+).*?\bi:([PTB])/g),
        match => [Number(match[1]), match[2]]),
      [[0, "T"], [1, "T"], [2, "T"], [3, "T"], [4, "T"], [5, "T"]]);
    } finally { await fs.destroy(); }
  });
}
