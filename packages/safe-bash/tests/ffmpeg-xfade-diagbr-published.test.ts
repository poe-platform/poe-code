import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { fixture, run } from "./commands/helpers.js";

// Recorded FFmpeg GBRP output, also matched by the n7.0.2 vf_xfade.c
// float32 model. PTS 3, 4 and 5 cover all 9,216 interior transition bytes.
const interiorHashes = [
  "cc1468af7fddf8946d3bb0978267ac8ead96155d8dc7c9a8b0ccae06de01eba3",
  "42b5ac079accbeb642b4edfa76c026baf35102dc4a22726adcec7d3ebc0a8360",
  "aec4d178c6c021254e162233abf740a39affeeaa0b004764c31eddd98a4b841d"
];

test("bundled ffmpeg diagbr matches float32 mask and mixing throughout the transition", async t => {
  const frameBytes = 32 * 32 * 3;
  const first = Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => (19 * i + 11) % 256));
  const second = Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => (13 * i + 95) % 256));
  const fs = await fixture({ "/in": first, "/clean": second });
  t.after(() => fs.destroy());
  const inputOptions = ["-f", "rawvideo", "-pixel_format", "gbrp", "-video_size", "32x32", "-framerate", "4"];
  const result = await run("ffmpeg", [
    "-v", "error", ...inputOptions, "-i", "/in", ...inputOptions, "-i", "/clean",
    "-filter_complex", "[0:v][1:v]xfade=duration=1:offset=0.5:transition=diagbr[out]",
    "-map", "[out]", "-vsync", "0", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"
  ], { fs, commands: [createFfmpegCommand()] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, 10 * frameBytes);
  for (let plane = 0; plane < 3; plane++) {
    // Double-precision mask/mixing produced 21 instead of 20 at x=14, y=0.
    assert.equal(output[3 * frameBytes + plane * 1024 + 14], 20);
  }
  for (const [index, expected] of interiorHashes.entries()) {
    const frame = output.subarray((index + 3) * frameBytes, (index + 4) * frameBytes);
    assert.equal(createHash("sha256").update(frame).digest("hex"), expected, `PTS ${index + 3}`);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), first);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/clean")), second);
});
