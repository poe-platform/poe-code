import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// Recorded @ffmpeg/core 0.12.10 references: six 32x24 YUVA444P frames,
// with independently varying planes and a different alpha plane in every frame.
const input = Buffer.from(Array.from({ length: 6 * 3072 }, (_, i) => {
  const sample = i % 3072;
  return (Math.floor(i / 3072) * 67 + Math.floor(sample / 768) * 71 +
    sample % 768 * 13 + Math.floor(sample % 768 / 32) * 9) % 256;
}));

for (const [filter, hash] of [
  ["null", "c2d82af5734e2cddb842af6f2b5322c78072592daa2b3c618b8ffe3cff5c2836"],
  ["unpremultiply=inplace=1", "6a8772cbd790e6ec79a5533f527df78479280fa1ddb1059feba18c9b52ac1752"],
  ["unpremultiply=inplace=1:planes=1", "ed6f65a021c398becf7a988bbfbce02adf1adc4c9d5a39d8b875e55e8371f22e"]
] as const) {
  test(`bundled ${filter} preserves six YUVA444P frames and their alpha`, async t => {
    const fs = await fixture({ "/in": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
      "-video_size", "32x24", "-framerate", "25", "-i", "/in", "-vf", filter,
      "-vsync", "0", "-f", "rawvideo", "/out"], { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    assert.equal(createHash("sha256").update(output).digest("hex"), hash);
    for (let frame = 0; frame < 6; frame++) {
      const start = frame * 3072;
      const untouched = filter.endsWith("planes=1") ? 768 : 2304;
      assert.deepEqual(output.subarray(start + untouched, start + 3072), input.subarray(start + untouched, start + 3072));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}

// Compact recorded planes exercise masks, limited-range luma, chroma division,
// saturation and alpha preservation without converting through RGB.
const planes = ["29558fd72d91038311ad570fd5a98b7b", "79859fc7fd4193f361dd67ffa5591beb",
  "c9b5afb7cdf12363b10d77ef7509ab5b", "19e5bfa79da1b3d3013d87df45b93bcb"];
const unpremultiplied = ["ff5cb9ff3fdc109affff9610ffe2ff96", "3985a9ecff1d9bff9fff51ffff4bccff",
  "ffbbbed3fdfffc5dffa06ffe58dcff52", planes[3]!];

for (const mask of [0, 1, 2, 4, 8, 15]) {
  test(`bundled inplace YUVA444P unpremultiply applies plane mask ${mask}`, async t => {
    const fs = await fixture({ "input": Buffer.from(planes.join(""), "hex") });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
      "-video_size", "4x4", "-framerate", "1", "-i", "input", "-vf", `unpremultiply=inplace=1:planes=${mask}`,
      "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "pipe:1"], { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdoutBytes.toString("hex"), planes.map((plane, index) =>
      mask & (1 << index) ? unpremultiplied[index] : plane).join(""));
  });
}

test("bundled inplace YUVA444P unpremultiply also works in a single-input filter graph", async t => {
  const fs = await fixture({ "input": Buffer.from(planes.join(""), "hex") });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
    "-video_size", "4x4", "-framerate", "1", "-i", "input",
    "-filter_complex", "[0:v]unpremultiply=inplace=1[out]", "-map", "[out]",
    "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "pipe:1"], { fs, commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdoutBytes.toString("hex"), unpremultiplied.join(""));
});
