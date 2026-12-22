import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Native FFmpeg 7.0.2: two 4x4 frames at 10 fps. Each ramp sample is
// (pixelIndex * 1319 + frameIndex * 731) % 65536, before endian encoding.
const ramp = Buffer.from("000027054e0a750f9c14c319ea1e112438295f2e8633ad38d43dfb422248494ddb020208290d501277179e1cc521ec26132c3a316136883baf40d645fd4a2450", "hex");
const reduced = Buffer.from("00050a0f14191f24292e33383e42484d02080d12171c22262c31363b40454b4f", "hex");

for (const format of ["gray16le", "gray16be"]) {
  for (const [name, samples, expected] of [
    ["nonuniform ramp", ramp, reduced],
    ["uniform black", Buffer.alloc(64), Buffer.alloc(32)],
    ["uniform white", Buffer.alloc(64, 255), Buffer.alloc(32, 255)]
  ] as const) {
    test(`bundled ffmpeg reduces ${format} ${name} to native gray bytes`, async () => {
      const input = Buffer.from(samples);
      if (format === "gray16be") input.swap16();
      const fs = createMemoryFuseFileSystem();
      let reserved = 0, peak = 0, checks = 0, stderr = "", stdoutBytes = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "10", "-i", "/in", "-vf", "null",
            "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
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
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 0);
        assert.ok(peak > 0);
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    });
  }
}
