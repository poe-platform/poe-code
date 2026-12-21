import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves gray frames and reports populated SITI statistics", async () => {
  const input = Buffer.alloc(32 * 32 * 4);
  for (let n = 0; n < 4; n++) {
    for (let y = 4; y < 28; y++) input.fill(200, n * 1024 + y * 32 + 4 + n, n * 1024 + y * 32 + 28);
  }
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", "siti=print_summary=1",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    // FFmpeg 7.0.2 recorded output: ignore its initial empty graph summary.
    const start = stderr.lastIndexOf("SITI Summary:");
    const expected = "SITI Summary:\nTotal frames: 4\n\n" +
      "Spatial Information:\nAverage: 319.074768\nMax: 323.026428\nMin: 315.061340\n\n" +
      "Temporal Information:\nAverage: 22.693262\nMax: 30.257683\nMin: 0.000000\n";
    assert.equal(stderr.slice(start, start + expected.length), expected);
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
