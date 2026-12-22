import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-scale-chroma.json" with { type: "json" };

// FFmpeg 7.0.2 native recording: two 8x8 YUV444 frames with alternating chroma.
// Identity scale changes only the sampling format; luma must remain exact.
for (const { format, outputHex } of recorded.cases) {
  for (const filter of ["null", "scale=iw:ih", "scale=iw:ih:flags=bicubic"]) {
    test(`bundled ffmpeg preserves luma when ${filter} converts YUV444 to ${format}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(recorded.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size",
          "8x8", "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
          "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(outputHex, "hex"));
      const frameBytes = format === "yuv420p" ? 96 : 128;
      assert.equal(output.length, frameBytes * 2);
      for (let frame = 0; frame < 2; frame++) {
        assert.deepEqual(output.subarray(frame * frameBytes, frame * frameBytes + 64),
          input.subarray(frame * 192, frame * 192 + 64));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    });
  }
}
