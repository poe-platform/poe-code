import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 outputs for three 16x16 YUV444P frames at 4 fps.
for (const [options, plane, hash] of [
  ["all_mode=negation", -1, "4f6d1d38242344621f237078e22b8c1ed89ab7ee3405713f858464919fd6d635"],
  ["all_mode=14", -1, "4f6d1d38242344621f237078e22b8c1ed89ab7ee3405713f858464919fd6d635"],
  ["c0_mode=negation", 0, "5e58ef60f7a3b855e1fbcf4b7c55bf47ff397046418822e800be22963a6cdfa9"],
  ["c2_mode=14", 2, "03ac1c346782d28f1ef150ca1a1135e641c7c07e010dad3393a94a4e2c290ee9"]
] as const) {
  test(`bundled tblend applies temporal negation with ${options}`, async t => {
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
    assert.equal(output.length, 1536);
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
