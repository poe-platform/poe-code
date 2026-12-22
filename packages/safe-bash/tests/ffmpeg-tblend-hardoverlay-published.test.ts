import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 outputs for three 16x16 YUV444P frames at 4 fps.
for (const [options, plane, hash] of [
  ["all_mode=hardoverlay", -1, "dc02f6b2d8f1c6abfdf845a8d8a33d747618ed1849154cdf145beff3751eeab6"],
  ["all_mode=39", -1, "dc02f6b2d8f1c6abfdf845a8d8a33d747618ed1849154cdf145beff3751eeab6"],
  ["c0_mode=hardoverlay", 0, "078ef87e6e6729119ba79cc89c65349abd174a23dd14f7af053c4f99354b3f8f"],
  ["c2_mode=39", 2, "f5c9df61efcb373103ffc58ddef46bba96f319a731631a4abd4a7e98a433a2a2"]
] as const) {
  test(`bundled tblend applies hardoverlay to adjacent frames with ${options}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(Array.from({ length: 3 * 768 }, (_, offset) => {
      const i = offset % 256, p = Math.floor(offset / 256) % 3, frame = Math.floor(offset / 768);
      return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * p) % 256;
    }));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", `tblend=${options}`,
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
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 2 * 768);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    if (plane >= 0) {
      for (let frame = 0; frame < 2; frame++) {
        for (let p = 0; p < 3; p++) {
          if (p === plane) continue;
          const start = frame * 768 + p * 256;
          assert.deepEqual(output.subarray(start, start + 256), input.subarray(start + 768, start + 1024));
        }
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
