import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 outputs retain all 72 YUV420 samples for these filters.
for (const filter of [
  "scale=h=6", "scale=height=6", "scale=force_original_aspect_ratio=decrease",
  "scale=force_divisible_by=2", "scale=w=8:h=6", "scale=width=8:height=6",
  "scale=8x6", "scale=w=8x6", "scale=width=8x6", "scale=w=iw:h=ih:flags=bicubic",
  "scale=w=iw:h=ih:flags=bilinear", "scale=w=iw:h=ih:flags=area",
  "scale=w=iw:h=ih:flags=lanczos", "null"
]) {
  test(`bundled ffmpeg preserves YUV420 samples with ${filter}`, async () => {
    const input = Uint8Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216);
    const fs = createMemoryFuseFileSystem();
    const stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
          "-video_size", "8x6", "-i", "/in", "-vf", filter,
          "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, stdin: toByteSource(""),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        signal: new AbortController().signal
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.deepEqual(await readFuseFile(fs, "/out"), input);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
    } finally { await fs.destroy(); }
  });
}
