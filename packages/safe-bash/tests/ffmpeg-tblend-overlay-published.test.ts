import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings for three 16x16 YUV444P frames at 4 fps.
// Each output combines the current frame with the previous frame.
for (const [options, plane, expected] of [
  ["all_mode=overlay", -1, "a2c6e915e6d5cdf648c6f1440f2f4366e6117f61b35813a3e6eba819dd239a7d"],
  ["all_mode=16", -1, "a2c6e915e6d5cdf648c6f1440f2f4366e6117f61b35813a3e6eba819dd239a7d"],
  ["c0_mode=overlay", 0, "9aa0d00729c229aaac6d30529daeebc1553fc444d9f53c13e5ed1c6cfde15881"],
  ["c2_mode=16", 2, "d2d50bfdbdb096cc746350e9c05f4024314e451d95cd16640383374a2c313bad"]
] as const) {
  test(`bundled tblend applies temporal overlay with ${options}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.concat(Array.from({ length: 3 }, (_, frame) =>
      Array.from({ length: 3 }, (_, component) => Buffer.from(Array.from({ length: 256 },
        (_, i) => (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * component) % 256)))).flat());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "16x16",
        "-framerate", "4", "-i", "/in", "-vf", `tblend=${options}`, "-fps_mode", "passthrough",
        "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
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
    assert.equal(createHash("sha256").update(output).digest("hex"), expected);
    if (plane >= 0) {
      for (let frame = 0; frame < 2; frame++) {
        for (let component = 0; component < 3; component++) {
          if (component === plane) continue;
          const offset = frame * 768 + component * 256;
          assert.deepEqual(output.subarray(offset, offset + 256), input.subarray(offset + 768, offset + 1024));
        }
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
