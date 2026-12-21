import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 summaries; the rectangles are recreated in memory.
for (const [width, height, frames, summary] of [
  [32, 32, 4, "VFR:0.000000 (0/3)"],
  [64, 48, 4, "VFR:0.000000 (0/3)"],
  [64, 48, 8, "VFR:0.000000 (0/7)"]
] as const) {
  test(`bundled vfrdet preserves ${width}x${height}/${frames} frames and counts intervals`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
    }
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", "vfrdet",
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      const reports = stderr.split("\n").filter(line => line.includes("VFR:"));
      assert.equal(reports.at(-1)?.slice(reports.at(-1)!.indexOf("VFR:")).trim(), summary);
      assert.equal(reserved, 0);
    } finally {
      await fs.destroy();
    }
  });
}
