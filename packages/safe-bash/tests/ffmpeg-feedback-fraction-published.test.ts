import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const frames of [2, 5]) {
  for (const x of ["1.9", "2"]) {
    it(`bundled ffmpeg rounds feedback x=${x} to column 2 for ${frames} frames`, async () => {
      const input = Buffer.from(Array.from({ length: frames * 256 }, (_, i) =>
        (523 * Math.floor(i / 256) + 251 * Math.floor(i % 256 / 16) + 137 * (i % 16) + 57) % 256));
      // FFmpeg 7.0.2 mirrors only columns 2..5 on rows 1..4 in each frame.
      const expected = Buffer.from(input);
      for (let frame = 0; frame < frames; frame++) for (let y = 1; y <= 4; y++) {
        expected.subarray(frame * 256 + y * 16 + 2, frame * 256 + y * 16 + 6).reverse();
      }
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/in", input);
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
            "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-filter_complex",
            `[0:v][loop]feedback=x=${x}:y=1:w=4:h=4[main][crop];[crop]hflip[loop]`,
            "-map", "[main]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      } finally { await fs.destroy(); }
    });
  }
}

for (const x of ["-0.1", "2147483647.1"]) {
  it(`bundled ffmpeg rejects out-of-range feedback x=${x} before rounding`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", new Uint8Array(256));
      await writeFuseFile(fs, "/out", new TextEncoder().encode("keep existing output"));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "16x16", "-i", "/in", "-filter_complex",
          `[0:v][loop]feedback=x=${x}:y=1:w=4:h=4[main][crop];[crop]hflip[loop]`,
          "-map", "[main]", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes("out of range"), stderr);
      assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "keep existing output");
    } finally { await fs.destroy(); }
  });
}
