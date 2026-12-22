import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

const srt = "1\n00:00:00,000 --> 00:00:02,000\nFirst\n\n2\n00:00:01,500 --> 00:00:03,000\nSecond\n\n3\n00:00:03,500 --> 00:00:04,500\nThird\n";
// Authored 2x2 PGS picture at (10,10), cleared after one second.
const pgs = Buffer.from(
  "50470000000000000000160013014000b41000008000000100000000000a000a" +
  "5047000000000000000017000a010000000000014000b4" +
  "5047000000000000000014000c0000001080800001eb8080ff" +
  "50470000000000000000150013000000c000000c000200020101000001010000" +
  "50470000000000000000800000" +
  "504700015f900000000016000b014000b410000100000000" +
  "504700015f9000000000800000", "hex");

for (const bitmap of [false, true]) {
  for (const size of ["160x90", "320x180"]) {
    test(`bundled ffmpeg accepts ${size} canvas on ${bitmap ? "PGS" : "SubRip"} input`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = bitmap ? pgs : new TextEncoder().encode(srt);
      await writeFuseFile(fs, "/in", input);
      let stdout = "", stderr = "", reserved = 0, peak = 0, checks = 0;
      const context = { command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes: number) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      };
      const result = await createFfmpegCommand().execute({ ...context,
        args: ["-v", "error", ...(bitmap ? ["-fix_sub_duration"] : []), "-canvas_size", size,
          "-f", bitmap ? "sup" : "srt", "-i", "/in",
          ...(bitmap ? ["-c:s", "dvdsub"] : []), "-f", bitmap ? "matroska" : "srt", "/out"] });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, "");
      assert.ok(checks > 0);
      assert.ok(peak > input.length);
      assert.equal(reserved, 0);
      if (bitmap) {
        const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
          args: ["-v", "error", "-count_packets", "-show_entries",
            "stream=codec_name,width,height,nb_read_packets:format=duration", "-of", "json", "/out"] });
        assert.equal(probe.exitCode, 0, stderr);
        const metadata = JSON.parse(stdout);
        const [width, height] = size.split("x").map(Number);
        // Native FFmpeg 7.0.2: the canvas changes; one one-second DVD packet remains.
        assert.deepEqual(metadata.streams, [{ codec_name: "dvd_subtitle", width, height, nb_read_packets: "1" }]);
        assert.equal(metadata.format.duration, "1.000000");
      } else {
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), `${srt}\n`);
      }
      assert.deepEqual(await readFuseFile(fs, "/in"), new Uint8Array(input));
      assert.equal(reserved, 0);
    });
  }
}
