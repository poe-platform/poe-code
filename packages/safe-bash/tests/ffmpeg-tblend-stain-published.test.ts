import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings for three 16x16 YUV444P frames at 4 fps.
// Stain combines corresponding current and previous samples with native integer conversion.
for (const [options, plane, expected] of [
  ["all_mode=stain", -1, "1048a3fc6dfb907c0c5049fdb12f0f7ad979ab4840fbed58967bc7f30453ca5a"],
  ["all_mode=37", -1, "1048a3fc6dfb907c0c5049fdb12f0f7ad979ab4840fbed58967bc7f30453ca5a"],
  ["c0_mode=stain", 0, "bc2e366c6742f4344ac3e03f9db3449a0d87678a363eb56c0d81fb7a5d9e6973"],
  ["c2_mode=37", 2, "82dc3d9f9c80efd1e451327f724721df1cf97f90d999e65600de5d8e7a817bcf"]
] as const) {
  test(`bundled tblend applies temporal stain with ${options}`, async t => {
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
