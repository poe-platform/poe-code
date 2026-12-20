import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// FFmpeg 7.0.2 and 5.1.4 agree byte-for-byte with explicit 32-sample frames.
// The intersecting first frame retains multiplication signs; the silent second
// frame is filled with positive zero, even for negative input samples.
for (const [curve, hash] of [
  ["ipar", "3481fcf8ba56321dd3e5e0e6c2eea33b9deb13d34b520739a2f27b2164b5a8f2"],
  ["qua", "a356dac0b5f7750587a6f9ad1b84403c84571f1790e3e2eb6aba23d5f78309ec"],
  ["squ", "5c4c39b154473ebd46d6549c7c0d0d53d0e4607540125a1638464f642771e809"]
]) {
  test(`bundled afade ${curve} fills complete silent floating frames with positive zero`, async t => {
    const input = Buffer.alloc(64 * 16);
    for (let i = 0; i < 64; i++) {
      input.writeDoubleLE((i % 7 - 3) / 32, i * 16);
      input.writeDoubleLE((i % 5 - 2) / 64, i * 16 + 8);
    }
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-af", `asetnsamples=n=32:p=0,afade=t=out:ss=5:ns=16:curve=${curve}`, "-f", "f64le", "/out"],
    { fs, cwd: "/", commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    assert.equal(Object.is(output.readDoubleLE(21 * 16), -0), true);
    assert.deepEqual(output.subarray(32 * 16), Buffer.alloc(32 * 16));
  });
}

for (const [options, start, gain] of [
  ["t=in:ss=37:ns=16", 0, null],
  ["t=in:ss=32:ns=16", 0, 0],
  ["t=out:ss=5:ns=16:silence=0.25", 32, 0.25],
  ["t=out:ss=5:ns=16:enable=0", 32, 1],
  ["t=in:ss=5:ns=16:unity=0", 32, 0]
] as const) {
  test(`bundled afade preserves frame gain semantics for ${options}`, async t => {
    const input = Buffer.alloc(64 * 16);
    for (let i = 0; i < 128; i++) input.writeDoubleLE([-0.5, -0, 0.5, 0][i % 4]!, i * 8);
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "f64le", "-ar", "8000", "-ac", "2", "-i", "/in",
      "-af", `asetnsamples=n=32:p=0,afade=${options}`, "-f", "f64le", "/out"],
    { fs, cwd: "/", commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    const expected = Buffer.alloc(32 * 16);
    if (gain !== null) {
      for (let i = 0; i < 64; i++) expected.writeDoubleLE(input.readDoubleLE(start * 16 + i * 8) * gain, i * 8);
    }
    assert.deepEqual(output.subarray(start * 16, (start + 32) * 16), expected);
  });
}
