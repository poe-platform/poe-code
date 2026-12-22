import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-premultiply-float.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs are the original 64-byte planes of these two
// 4x4 GBRAPF32LE frames, in G, B, R, A order, without any sample conversion.
const input = Buffer.from(fixture.inputHex, "hex");

for (const [filter, plane] of [
  ["alphaextract", 3], ["extractplanes=a", 3], ["extractplanes=r", 2],
  ["extractplanes=g", 0], ["extractplanes=b", 1]
] as const) {
  test(`bundled ffmpeg preserves original float32 samples through ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let checks = 0;
    let reserved = 0;
    let peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gbrapf32le", "-video_size", "4x4",
        "-framerate", "10", "-i", "/in", "-vf", filter,
        "-pix_fmt", "grayf32le", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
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
    assert.equal(output.length, 128);
    for (let frame = 0; frame < 2; frame++) {
      const start = frame * 256 + plane * 64;
      assert.deepEqual(output.subarray(frame * 64, (frame + 1) * 64), input.subarray(start, start + 64),
        `frame ${frame} original plane`);
    }
    if (plane === 3) {
      assert.deepEqual([0, 4, 8, 12].map(offset => output.readFloatLE(offset)),
        [0, 2 ** -24, 2 ** -20, 2 ** -16]);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= input.length + output.length);
    assert.equal(reserved, 0);
  });
}
