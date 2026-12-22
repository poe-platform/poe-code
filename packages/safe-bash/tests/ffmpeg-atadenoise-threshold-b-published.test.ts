import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: twelve 16x16 YUV444P frames, with all planes enabled.
const inputLevels = [31, 34, 30, 36, 48, 38, 41, 59, 42, 43, 39, 47];
const averagedLevels = [34, 34, 36, 39, 40, 41, 42, 44, 44, 44, 44, 44];
const lowThresholdLevels = [31, 32, 32, 36, 48, 38, 40, 59, 42, 41, 41, 47];

function frames(levels: readonly (readonly number[])[]) {
  return Buffer.from(Array.from({ length: 12 * 3 * 256 }, (_, index) => {
    const frame = Math.floor(index / (3 * 256));
    const plane = Math.floor(index / 256) % 3;
    const x = index % 16, y = Math.floor(index % 256 / 16);
    return levels[plane]![frame]! + 60 * plane + (3 * x + 4 * y) % 40;
  }));
}

test("bundled atadenoise applies independent chroma B thresholds with all planes enabled", async () => {
  const input = frames([inputLevels, inputLevels, inputLevels]);
  const baseline = frames([averagedLevels, averagedLevels, averagedLevels]);
  for (const selectedPlane of [0, 1, 2]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "", checks = 0, reserved = 0, peak = 0;
      const memoryBytes = 64 * 1024 * 1024;
      const result = await createFfmpegCommand({ limits: { memoryBytes, timeoutMs: 1000 } }).execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf",
          `atadenoise=a=0:p=7:s=9:0a=0.1:0b=0.3:1a=0.1:1b=${selectedPlane === 1 ? 0.02 : 0.3}:2a=0.1:2b=${selectedPlane === 2 ? 0.02 : 0.3}`,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, frames([averagedLevels,
        selectedPlane === 1 ? lowThresholdLevels : averagedLevels,
        selectedPlane === 2 ? lowThresholdLevels : averagedLevels]));
      const changes = [0, 0, 0];
      for (const [index, value] of output.entries()) {
        if (value !== baseline[index]) changes[Math.floor(index / 256) % 3]!++;
      }
      assert.deepEqual(changes, [0, selectedPlane === 1 ? 3072 : 0, selectedPlane === 2 ? 3072 : 0]);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > inputLevels.length);
      assert.equal(peak, memoryBytes + 2 * 65536);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  }
});
