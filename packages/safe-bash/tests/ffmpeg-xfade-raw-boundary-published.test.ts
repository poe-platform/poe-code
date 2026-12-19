import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { fixture, run } from "./commands/helpers.js";

// Full-output digests recorded from FFmpeg n7.0.2: 8 GBRP frames per input,
// 4 fps, duration 1, offset 0.5. The first transition frame reads adjacent
// rows/planes and the packet's zero padding, never the next decoded frame.
for (const [transition, firstSample, digest] of [
  ["slideleft", 242, "d6dbd6580d7472a4ed85030e819d1e0c6b7e8f0c7b88f47c1990a5e4466d9708"],
  ["slideup", 122, "c3f9a6cde990626cddf976ac29bd5c110c7b58031d250b239adaac009b5f6fdd"]
] as const) {
  test(`bundled ffmpeg ${transition} preserves direct rawvideo onset samples`, async t => {
    const frameBytes = 11 * 9 * 3;
    const first = Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => (19 * i + 11) % 256));
    const second = Buffer.from(first.map((_, i) => (13 * i + 95) % 256));
    const fs = await fixture({ "/in": first, "/in2": second });
    t.after(() => fs.destroy());
    const options = ["-f", "rawvideo", "-pixel_format", "gbrp", "-video_size", "11x9", "-framerate", "4"];
    const result = await run("ffmpeg", [
      "-v", "error", ...options, "-i", "/in", ...options, "-i", "/in2",
      "-filter_complex", `[0:v][1:v]xfade=duration=1:offset=0.5:transition=${transition}[out]`,
      "-map", "[out]", "-vsync", "0", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"
    ], { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, frameBytes * 10);
    assert.equal(output[frameBytes * 2], firstSample);
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
  });
}
