import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg preserves gray frames and reports blur measurements", async () => {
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
        "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", "blurdetect,metadata=mode=print",
        "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
    // FFmpeg 7.0.2 recorded diagnostics, excluding host banners and filter addresses.
    const lines = stderr.split("\n").map(line => line.slice(line.indexOf("] ") + 2));
    assert.deepEqual(lines.filter(line => line.startsWith("frame:") || line.startsWith("lavfi.blur=")), [
      "frame:0    pts:0       pts_time:0", "lavfi.blur=4.100000",
      "frame:1    pts:1       pts_time:0.25", "lavfi.blur=4.100000",
      "frame:2    pts:2       pts_time:0.5", "lavfi.blur=4.100000",
      "frame:3    pts:3       pts_time:0.75", "lavfi.blur=4.100000"
    ]);
    assert.ok(lines.includes("blur mean: 4.0999999"), stderr);
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
