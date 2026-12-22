import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-gbrapf32be.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 preserves these two 4x4 big-endian float32 GBRAP frames
// byte-for-byte through both null and stream copy, including sub-8-bit alpha.
for (const mode of ["null", "copy"]) {
  test(`bundled ffmpeg preserves big-endian float GBRAP through ${mode}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let checks = 0;
    let reserved = 0;
    let peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gbrapf32be",
        "-video_size", "4x4", "-framerate", "10", "-i", "/in",
        ...(mode === "copy" ? ["-c:v", "copy"] : ["-vf", "null"]),
        "-pix_fmt", "gbrapf32be", "-f", "rawvideo", "/out"],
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
    assert.equal(output.length, 512);
    assert.deepEqual(output, input);
    assert.deepEqual([0, 1, 2, 3].map(i => output.readFloatBE(192 + i * 4)),
      [0, 2 ** -24, 2 ** -20, 2 ** -16]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= input.length + output.length);
    assert.equal(reserved, 0);
  });
}
