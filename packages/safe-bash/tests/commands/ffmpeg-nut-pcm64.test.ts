import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// Recorded FFmpeg 5.1.4: both codecs encode all 1025 samples, with each
// signed PCM16 value shifted left 48 bits, and decode losslessly to PCM16.
for (const endian of ["le", "be"]) {
  test(`bundled FFmpeg encodes and copies signed 64-bit ${endian} NUT audio`, async t => {
    const input = Buffer.alloc(1025 * 2);
    const expected = Buffer.alloc(1025 * 8);
    for (let i = 0; i < 1025; i++) {
      const value = (733 * i) % 16384 - 8192;
      input.writeInt16LE(value, i * 2);
      if (endian === "le") expected.writeBigInt64LE(BigInt(value) << 48n, i * 8);
      else expected.writeBigInt64BE(BigInt(value) << 48n, i * 8);
    }
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const commands = [createFfmpegCommand()];
    const encoded = await run("ffmpeg", ["-v", "error", "-y", "-f", "s16le", "-ar", "48000",
      "-ac", "1", "-i", "/in", "-c:a", `pcm_s64${endian}`, "-f", "nut", "/out.nut"], { fs, commands });
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    const copied = await run("ffmpeg", ["-v", "error", "-i", "/out.nut", "-c:a", "copy", "/copy.nut"], { fs, commands });
    assert.equal(copied.exitCode, 0, copied.stderr);
    for (const path of ["/out.nut", "/copy.nut"]) {
      const packets = await run("ffmpeg", ["-v", "error", "-i", path, "-map", "0:a:0",
        "-c:a", "copy", "-f", "data", "pipe:1"], { fs, commands });
      assert.equal(packets.exitCode, 0, packets.stderr);
      assert.deepEqual(packets.stdoutBytes, expected);
    }
    const decoded = await run("ffmpeg", ["-v", "error", "-i", "/out.nut",
      "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"], { fs, commands });
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.deepEqual(decoded.stdoutBytes, input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
