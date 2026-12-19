import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { fixture, run } from "./commands/helpers.js";

// Six GBRP frames recorded with FFmpeg 5.1.4 (@ffmpeg/core 0.12.10).
// Both axes include the float32 boundary at size=16, P=.75, coordinate=12,
// plus geometry controls and genuine nearest-even ties. No native oracle runs.
for (const [transition, width, height, digest] of [
  ["squeezeh", 16, 11, "6fad53636bb168a101887993e9468cfd20f7fe0fd2b03247f93d41c338ef2c49"],
  ["squeezev", 16, 11, "a9dc817a9fad7f53e98dfa2ad1686e48ffb7ba603bae710a5cbbe417962e55fe"],
  ["squeezeh", 11, 16, "ec25549538ebbf51dd594a9a5af7dbf3ff9e9f1c8873f5a649fc7eb192a4ec6f"],
  ["squeezev", 11, 16, "612ee55e768bc49dad37f7670d6413fc3ad0532962e762f16ba5114c4523968b"],
  ["squeezeh", 10, 13, "b85a106be8d1c0d34967fb5ff3afaaa542bf39a3aaff647c5ec8dca3a790c066"],
  ["squeezev", 10, 13, "2278a9bb3983c1802516d5f0aebbc7743b7f6a9790196801237a7f972bc7dca3"],
  ["squeezeh", 13, 10, "99a22ba20562a71b548c40aaafa863204c703d471511e4c3040282ec9287d202"],
  ["squeezev", 13, 10, "82b60aeb348043cf658bd95a35091e4d0d1b9130aebf545da712663647fd703f"]
] as const) {
  test(`bundled ffmpeg ${transition} matches float32 sampling at ${width}x${height}`, async t => {
    const pixels = width * height;
    const frameBytes = pixels * 3;
    const first = Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => (19 * i + 11) % 256));
    const second = Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => (13 * i + 95) % 256));
    const fs = await fixture({ "/in": first, "/clean": second });
    t.after(() => fs.destroy());
    const inputOptions = ["-f", "rawvideo", "-pixel_format", "gbrp", "-video_size", `${width}x${height}`, "-framerate", "4"];
    const result = await run("ffmpeg", [
      "-v", "error", ...inputOptions, "-i", "/in", ...inputOptions, "-i", "/clean",
      "-filter_complex", `[0:v][1:v]xfade=duration=1:offset=0.5:transition=${transition}[out]`,
      "-map", "[out]", "-frames:v", "6", "-vsync", "0", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"
    ], { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 6 * frameBytes);
    const horizontal = transition === "squeezev";
    const size = horizontal ? width : height;
    if (size === 16) {
      for (let plane = 0; plane < 3; plane++) {
        for (let cross = 0; cross < (horizontal ? height : width); cross++) {
          const offset = 3 * frameBytes + plane * pixels;
          const target = horizontal ? cross * width + 12 : 12 * width + cross;
          const source = horizontal ? cross * width + 13 : 13 * width + cross;
          assert.equal(output[offset + target], first[offset + source], `plane ${plane}, cross ${cross}`);
        }
      }
    }
    if (size === 16 || size === 10) {
      // At P=.5 the center samples 7.5 -> 8 or 4.5 -> 4 (nearest even).
      const source = size === 16 ? 8 : 4;
      const target = horizontal ? size / 2 : size / 2 * width;
      assert.equal(output[4 * frameBytes + target], first[4 * frameBytes + (horizontal ? source : source * width)]);
    }
    assert.equal(createHash("sha256").update(output).digest("hex"), digest);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), first);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/clean")), second);
  });
}
