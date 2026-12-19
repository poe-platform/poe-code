import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Smoke-test the published command at odd dimensions with chroma, alpha, and word precision.
for (const [format, samples, depth] of [
  ["yuv422p", 35 + 2 * 4 * 5, 8],
  ["yuva420p", 2 * 35 + 2 * 4 * 3, 8],
  ["yuv444p16le", 3 * 35, 16]
] as const) {
  for (const filter of ["scale=7:5:flags=neighbor", "null"]) {
    test(`bundled ffmpeg preserves two odd-sized ${format} frames through ${filter}`, async () => {
      const input = Buffer.from(Array.from({ length: 2 * samples }, (_, i) => {
        const value = i === 0 ? 0 : i === 1 ? 2 ** depth - 1 : (i * 317) % 2 ** depth;
        return depth === 8 ? [value] : [value & 255, value >> 8];
      }).flat());
      const original = Buffer.from(input);
      const fs = createMemoryFuseFileSystem();
      let stderr = "";
      try {
        await writeFuseFile(fs, "/in.raw", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "7x5", "-framerate", "4", "-i", "/in.raw", "-vf", filter,
            "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out.raw"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), original);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), original);
        assert.deepEqual(input, original);
      } finally {
        await fs.destroy();
      }
    });
  }
}
