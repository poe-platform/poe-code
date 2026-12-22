import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-bitplanenoise-rounding.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 YUV444P frames and ordered metadata. The second
// 32x32 V mask has 524 set samples: 0.9765625 must round to 0.976562.
for (const { size, input: compressed, mask, metadata } of cases) {
  for (const render of [0, 1]) {
    test(`bundled bitplanenoise rounds ${size}x${size} scores with filter=${render}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = inflateSync(Buffer.from(compressed, "base64"));
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in",
          "-vf", `bitplanenoise=filter=${render},metadata=mode=print:file=/stats`,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), render ? inflateSync(Buffer.from(mask, "base64")) : input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/stats")), metadata);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024);
      assert.equal(reserved, 0);
    });
  }
}
