import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves gray frames and reports blockiness", async () => {
  const input = Buffer.alloc(32 * 32 * 4);
  for (let n = 0; n < 4; n++) for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    input[(n * 32 + y) * 32 + x] = (x * 7 + y * 3 + n * 11 + Math.floor(x / 8) * 40) % 256;
  }
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", "blockdetect,metadata=mode=print",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    // FFmpeg 7.0.2 recordings, ignoring log prefixes and unrelated muxer output.
    const scores = stderr.split("\n").filter(line => line.includes("lavfi.block="))
      .map(line => line.slice(line.indexOf("lavfi.block=")));
    assert.deepEqual(scores, ["lavfi.block=9.193761", "lavfi.block=9.642976", "lavfi.block=10.464391", "lavfi.block=10.491906"]);
    assert.ok(stderr.includes("block mean: 9.9482584"), stderr);
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
