import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const format of ["rgba64le", "rgb48le", "yuv444p10le"]) {
  for (const complex of [false, true]) {
    test(`bundled ffmpeg retains ${format} samples through ${complex ? "complex" : "simple"} format`, async () => {
      const input = Buffer.from(
        "43007d00c1000f016701c9013502ab022b03b5034904e7048f054106fd06c30793086d09510a3f0b370c390d450e5b0f7b10a511d91217145f15b1160d187319e31a5d1ce11d6f1f0721a92255240b26cb279529692b472d2f2f21311d33233533374d39713b9f3dd73f19426544bb461b49854bf94d7750ff5291552d58d35a",
        "hex"
      ).subarray(0, format === "rgba64le" ? 128 : 96);
      if (format === "yuv444p10le") {
        for (let offset = 0; offset < input.length; offset += 2) {
          input.writeUInt16LE(input.readUInt16LE(offset) % 1024, offset);
        }
      }
      const fs = createMemoryFuseFileSystem();
      const errors: Uint8Array[] = [];
      try {
        await writeFuseFile(fs, "/in", input);
        const filter = `format=pix_fmts=${format}`;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "1", "-i", "/in",
            ...(complex ? ["-filter_complex", `[0:v]${filter}[v]`, "-map", "[v]"] : ["-vf", filter]),
            "-pix_fmt", format, "-vsync", "0", "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { errors.push(bytes.slice()); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally {
        await fs.destroy();
      }
    });
  }
}
