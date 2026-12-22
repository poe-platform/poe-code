import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-pad-high-depth.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: two 8x6 frames, a requested 13x11 canvas,
// and chroma-aligned 12x10 output at (2,2) or the bottom-right edge (4,4).
for (const entry of reference) {
  for (const [position, format, expected] of [
    ["3:3", "rawvideo", Buffer.from(entry.odd, "hex")],
    ["ow-iw:oh-ih", "rawvideo", Buffer.from(entry.edge, "hex")],
    ["ow-iw:oh-ih", "framecrc", Buffer.from(entry.framecrc)]
  ] as const) {
    test(`bundled ffmpeg aligns ${entry.format} pad ${position} (${format})`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(entry.input, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      let reserved = 0;
      let checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", entry.format,
          "-video_size", "8x6", "-framerate", "4", "-i", "/in",
          "-vf", `pad=iw+5:ih+5:${position}`, "-fps_mode", "passthrough",
          "-pix_fmt", entry.format, "-bitexact", "-f", format, "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, expected);
      if (format === "rawvideo") assert.equal(output.length, 720);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}
