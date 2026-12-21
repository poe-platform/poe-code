import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 preserves these constant fields and bypassed patterned samples exactly.
for (const planes of [1, 0]) {
  test(`bundled yaepblur preserves four grayscale frames with planes=${planes}`, async () => {
    const input = Buffer.from(Array.from({ length: 8 * 6 * 4 }, (_, i) => {
      const t = Math.floor(i / (8 * 6));
      return planes === 1 ? [64, 96, 160, 192][t % 4]! :
        (13 * (i % 8) + 29 * (Math.floor(i / 8) % 6) + 37 * t) % 256;
    }));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "8x6", "-framerate", "4", "-i", "/in", "-vf",
          `yaepblur=radius=1:sigma=128:planes=${planes}`, "-fps_mode", "passthrough",
          "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
