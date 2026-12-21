import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [range, descriptor] of [["limited", "tv"], ["full", "pc"]]) {
  test(`bundled ffmpeg retains gray samples and reports ${range} range`, async () => {
    const input = Buffer.from(Array.from({ length: 32 * 32 * 4 }, (_, i) => i % 256));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", `setrange=${range},showinfo`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      const reports = stderr.split("\n").filter(line => line.includes("] color_range:"));
      assert.equal(reports.length, 4, stderr);
      assert.ok(reports.every(line => line.includes(`color_range:${descriptor} `)), stderr);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
