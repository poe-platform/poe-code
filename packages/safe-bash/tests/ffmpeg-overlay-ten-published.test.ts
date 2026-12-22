import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-overlay-ten.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: four 8x6 main frames and three secondary frames.
// Explicit 10-bit overlay uses straight blending even for premultiplied alpha.
for (const [index, entry] of reference.cases.entries()) {
  for (const alpha of entry.alpha) {
    test(`bundled YUV444P10 overlay preserves native samples (${index}, ${alpha})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const main = Buffer.from(reference.input, "hex");
      const upper = Buffer.from(entry.secondary, "hex");
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/in2", upper);
      let stderr = "";
      let reserved = 0;
      let peak = 0;
      let checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error",
          "-f", "rawvideo", "-pixel_format", "yuv444p10le", "-video_size", "8x6", "-framerate", "4", "-i", "/in",
          "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "8x6", "-framerate", "4", "-i", "/in2",
          "-filter_complex", `[0:v][1:v]overlay=format=yuv444p10:alpha=${alpha}[o]`, "-map", "[o]",
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p10le", "-bitexact", "-f", "rawvideo", "/out"],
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
      assert.deepEqual(output, Buffer.from(entry.expected, "hex"));
      assert.equal(output.readUInt16LE(0), 176);
      assert.ok(peak >= 512 * 1024 * 1024);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), upper);
    });
  }
}
