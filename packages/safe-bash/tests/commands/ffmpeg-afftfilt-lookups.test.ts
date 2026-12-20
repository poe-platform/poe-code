import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// Rectangular 16-sample windows keep the FFT and PCM expectations exactly dyadic.
// Serial channel processing replaces a channel's lookup spectrum with its inverse.
for (const [name, real, imag, first, second, impulse] of [
  ["zeroed earlier channel", "0|real(b,0)", "0", 0, 0, false],
  ["earlier real inverse", "re*2|real(b,0)", "0", 1 / 128, 1 / 8, true],
  ["earlier imaginary inverse", "0|imag(b,0)", "eq(b,0)|0", 0, 4, true],
  ["later channel spectrum", "real(b,1)|re*2", "0", 3 / 256, 3 / 128, false],
  ["same channel spectrum", "real(b,ch)", "imag(b,ch)", 1 / 256, 3 / 256, false]
] as const) {
  test(`bundled afftfilt reads ${name} with one filter thread`, async t => {
    const input = Buffer.alloc(48 * 8), expected = Buffer.alloc(input.length);
    for (let i = 0; i < 48; i++) {
      input.writeInt32LE(8388608, i * 8);
      input.writeInt32LE(25165824, i * 8 + 4);
      expected.writeFloatLE(first, i * 8);
      expected.writeFloatLE(impulse && i % 16 !== 0 ? 0 : second, i * 8 + 4);
    }
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-y", "-filter_threads", "1",
      "-f", "s32le", "-ar", "8000", "-ac", "2", "-i", "/in", "-af",
      `asetnsamples=n=3:p=0,afftfilt=real='${real}':imag='${imag}':win_size=16:win_func=rect:overlap=0`,
      "-f", "f32le", "/out"], { fs, cwd: "/", commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
