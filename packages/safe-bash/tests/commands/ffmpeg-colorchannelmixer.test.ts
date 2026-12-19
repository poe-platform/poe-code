import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

// Native-depth reference contributions round to nearest even before summing.
for (const [format, input, filter, expected] of [
  ["rgb48le", "0100030005000101e503cb07ffff0180034005000100fdff",
    "colorchannelmixer=ra=1", "0100030005000101e503cb07ffff0180034005000100fdff"],
  ["rgba64le", "01000300050007000101e503cb07b10bffff0180034001c005000100fdff0000",
    "colorchannelmixer=rr=0.5:rg=0.5:gg=0.5:bb=0.5:aa=0.5",
    "02000200020004007202f201e603d80500c000400220006002000000fe7f0000"]
] as const) {
  test(`bundled ffmpeg preserves full ${format} precision through colorchannelmixer`, async t => {
    const bytes = Buffer.from(input.repeat(3), "hex");
    const fs = await fixture({ "in.raw": bytes });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "error", "-f", "rawvideo", "-pixel_format", format,
      "-video_size", "2x2", "-framerate", "4", "-i", "in.raw", "-vf", filter,
      "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/work/out.raw"],
    { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/out.raw")).toString("hex"), expected.repeat(3));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.raw")), bytes);
  });
}
