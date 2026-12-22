import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: two 8x8 yuv420p frames pass through unchanged.
const rawvideo = Buffer.from(Array.from({ length: 192 }, (_, i) => i % 96));
// AVI stream 0 has an unknown type and payload ABCD; stream 1 is PCM audio.
const avi = Buffer.from(
  "5249464630010000415649204c495354f40000006864726c61766968380000007d000000803e0000000000000000000008000000" +
  "0000000002000000400000000000000000000000000000000000000000000000000000004c495354440000007374726c73747268" +
  "380000007a7a7a7a7a7a7a7a0000000000000000000000000100000001000000000000000400000040000000ffffffff01000000" +
  "00000000000000004c4953545c0000007374726c7374726838000000617564730000000000000000000000000000000001000000" +
  "401f0000000000000800000040000000ffffffff020000000000000000000000737472661000000001000100401f0000803e0000" +
  "020010004c495354280000006d6f7669303077620400000041424344303177621000000048f430f818fc0000e803d007b80ba00f", "hex");

for (const unknown of [false, true]) {
  for (const copy of unknown ? [false, true] : [true]) {
    test(`bundled ffmpeg ${copy ? "with" : "without"} -copy_unknown preserves ${unknown ? "unknown stream mapping" : "ordinary rawvideo"}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = unknown ? avi : rawvideo;
      await writeFuseFile(fs, "/in", input);
      const args = unknown
        ? ["-v", "error", "-y", "-i", "/in", "-map", "0:0", "-c", "copy",
          ...(copy ? ["-copy_unknown"] : []), "-f", "data", "/out"]
        : ["-y", "-copy_unknown", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
          "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"];
      let stdout = "", stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, copy ? 0 : 234, stderr);
      assert.equal(stdout, "");
      if (copy) {
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), unknown ? Buffer.from("ABCD") : rawvideo);
      } else {
        assert.ok(stderr.includes("Cannot map stream #0:0 - unsupported type"), stderr);
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 0);
      assert.equal(reserved, 0);
    });
  }
}
