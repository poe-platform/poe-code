import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings for three 16x16 YUV444P frames at 4 fps.
// Freeze combines corresponding current and previous samples with native integer conversion.
for (const [options, plane, expected] of [
  ["all_mode=freeze", -1, "9f44ae660666ed33d3adb120072e686fa9e717affa3a6bcf410faad654cfc689"],
  ["all_mode=31", -1, "9f44ae660666ed33d3adb120072e686fa9e717affa3a6bcf410faad654cfc689"],
  ["c0_mode=freeze", 0, "152348d9fe2385a77b9473e49fbbaae7fc9338b7fcb983f4f9b7d4c6c9ce340b"],
  ["c2_mode=31", 2, "02d73468f22780d10ae6e91c4868f6a40f28bdadfed4d084eb8c2ec23d8ed6a8"]
] as const) {
  test(`bundled tblend applies temporal freeze with ${options}`, async t => {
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
