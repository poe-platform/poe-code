import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [format, bytesPerPixel] of [["rgb48le", 6], ["rgba64le", 8]] as const) {
  test(`bundled ffmpeg identity feedback preserves every ${format} channel inside and outside the tile`, async () => {
    const command = createFfmpegCommand();
    for (const [frames, rectangle] of [[2, undefined], [2, "x=2:y=2:w=4:h=6"], [4, "x=3:y=5:w=4:h=6"]] as const) {
      const frameBytes = 16 * 16 * bytesPerPixel;
      const input = Buffer.from(Array.from({ length: frames * frameBytes }, (_, offset) => {
        const i = offset % frameBytes;
        return (37 * i + 53 * Math.floor(i / 17) + 21 * Math.floor(offset / frameBytes)) % 256;
      }));
      const fs = createMemoryFuseFileSystem();
      let reserved = 0, peak = 0, checks = 0, stderr = "", stdoutBytes = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await command.execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "16x16", "-framerate", "4", "-i", "/in",
            ...(rectangle === undefined ? ["-vf", "null"] : ["-filter_complex",
              `[0:v][loop]feedback=${rectangle}[main][crop];[crop]null[loop]`, "-map", "[main]"]),
            "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdoutBytes += bytes.length; } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(stdoutBytes, 0);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input, rectangle ?? "null control");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 0, "execution must check the CPU budget");
        assert.ok(peak > input.length * 2, "the native runtime must reserve memory");
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    }
  });
}
