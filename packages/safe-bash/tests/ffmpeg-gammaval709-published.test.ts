import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-gammaval709.json" with { type: "json" };

// Recorded @ffmpeg/core 0.12.10 outputs for one 16x12 frame per case.
for (const { format, filter, inputBytes, expected } of reference) {
  test(`bundled ${format} ${filter} matches recorded bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(Array.from({ length: inputBytes }, (_, i) =>
      (37 * i + Math.floor(i / 9) + 47 * Math.floor(i / 192)) % 256));
    const stderr: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, stdin: toByteSource(""),
        signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-vsync", "0", "-pix_fmt", format, "-f", "rawvideo", "/out"],
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(expected, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}

for (const [filter, expected] of [
  ["lut=c0=gammaval709(0.5)", "0004090d1200002dff"],
  ["lut=c0=gammaval709(2)", "0004090d120d18adff"],
  ["lut=c0=gammaval(2)", "0000000000000040ff"],
  ["lut=c0=gammaval(0.5)", "000f161b1f232db4ff"]
] as const) {
  test(`bundled ${filter} preserves its curve across repeated grayscale frames`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from([0, 1, 2, 3, 4, 5, 8, 128, 255]);
    const stderr: Uint8Array[] = [];
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", Buffer.concat([input, input, input]));
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, stdin: toByteSource(""),
        signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "9x1",
          "-framerate", "4", "-i", "/in", "-vf", filter, "-vsync", "0",
          "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString("hex"), expected.repeat(3));
      assert.equal(reserved, 0);
    } finally {
      await fs.destroy();
    }
  });
}
