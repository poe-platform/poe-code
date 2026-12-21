import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 outputs for four 32x32 grayscale frames at 4 fps.
for (const [scan, hash] of [
  ["tff", "bcc9492256ceb82d826f409e4ed0b9929f97a4bc662f3cbdc2f90ddcdfaa2d70"],
  ["bff", "f02565b2e52514e7381b4e92174e0bb6c8f050594e4091c19e11b8dc03c1895c"]
] as const) {
  test(`bundled ffmpeg interlaces gray frame pairs ${scan}`, async () => {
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
          "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", `interlace=scan=${scan}:lowpass=off`,
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 32 * 32 * 2);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
