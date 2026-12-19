import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const format of ["rgba", "gbrap"]) {
  for (const filter of ["lut", "lut=r=negval:g=val/2:b=maxval:a=negval"]) {
    test(`bundled ffmpeg ${filter} preserves ${format} channel order across three frames`, async () => {
      // Three 16x12 frames, with distinct values in every component and frame.
      const input = Uint8Array.from({ length: 3 * 768 }, (_, i) =>
        (37 * i + Math.floor(i / 9) + 47 * Math.floor(i / 192)) % 256);
      // FFmpeg RGB lookup values: complement R/A, halve G, fill B. Physical
      // GBRAP planes are G, B, R, A; the default LUT leaves every byte intact.
      const expected = filter === "lut" ? input : input.map((value, i) => {
        const channel = format === "rgba" ? i % 4 : [1, 2, 0, 3][Math.floor((i % 768) / 192)];
        return channel === 1 ? Math.floor(value / 2) : channel === 2 ? 255 : 255 - value;
      });
      const fs = createMemoryFuseFileSystem();
      let reserved = 0, peak = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "16x12", "-framerate", "4", "-i", "/in", "-vf", filter,
            "-vsync", "0", "-pix_fmt", format, "-f", "rawvideo", "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          memoryBudget: {
            reserve(bytes) {
              reserved += bytes;
              peak = Math.max(peak, reserved);
              return () => { reserved -= bytes; };
            }
          }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(await readFuseFile(fs, "/out"), expected);
        assert.deepEqual(await readFuseFile(fs, "/in"), input);
        assert.ok(peak > 0);
        assert.equal(reserved, 0);
      } finally {
        await fs.destroy();
      }
    });
  }
}
