import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-elbg-codebook-length.json" with { type: "json" };

// Exact FFmpeg 7.0.2 recordings: the same multicolor RGBA input with four
// and eight representative vectors, one refinement step, and seed 42.
for (const { size, inputHex, outputs } of recordings) {
  for (const { length, framecrc } of outputs) {
    for (const option of ["codebook_length", "l"]) {
      test(`bundled ELBG ${size}x${size} ${option}=${length} matches recorded assignments`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        const input = Buffer.from(inputHex, "hex");
        await writeFuseFile(fs, "/in", input);
        let stderr = "", checks = 0, reserved = 0, peak = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
            "-video_size", `${size}x${size}`, "-framerate", "3", "-i", "/in", "-vf",
            `elbg=nb_steps=1:seed=42:pal8=0:use_alpha=0:${option}=${length}`,
            "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "framecrc", "/out"],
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
        assert.equal(stderr, "");
        assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), framecrc);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1);
        assert.ok(peak >= 512 * 1024 * 1024);
        assert.equal(reserved, 0);
      });
    }
  }
}
