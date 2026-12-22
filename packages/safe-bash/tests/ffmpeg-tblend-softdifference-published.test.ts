import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame output hashes recorded twice with FFmpeg 7.0.2.
for (const [options, plane, digest] of [
  ["all_mode=softdifference", -1, "6f60e40404dee69e1db88c9299acd269c35ca81d4d00e5d5d279376a19e30c6d"],
  ["all_mode=33", -1, "6f60e40404dee69e1db88c9299acd269c35ca81d4d00e5d5d279376a19e30c6d"],
  ["c0_mode=softdifference", 0, "5c6ee37933e4e907505a590ff59fe04b6dd41d83a9bc466fe80166dcce4cd025"],
  ["c2_mode=33", 2, "56113bc8f8e57730201d28d5fd8d1f9a23b7a7f853fc20861803363f368e1485"]
] as const) {
  test(`bundled tblend applies temporal softdifference with ${options}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(Array.from({ length: 3 * 3 * 256 }, (_, offset) => {
      const i = offset % 256;
      const component = Math.floor(offset / 256) % 3;
      const frame = Math.floor(offset / 768);
      return (13 + 37 * i + 53 * Math.floor(i / 17) + 21 * frame + 47 * component) % 256;
    }));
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
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
    for (let frame = 0; frame < 2; frame++) {
      for (let component = 0; component < 3; component++) {
        if (plane === -1 || component === plane) continue;
        const offset = frame * 768 + component * 256;
        assert.deepEqual(output.subarray(offset, offset + 256), input.subarray(offset + 768, offset + 1024));
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
