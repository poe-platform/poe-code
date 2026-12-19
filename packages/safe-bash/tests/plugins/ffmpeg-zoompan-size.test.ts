import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { ffmpegCommands } from "../../src/commands/ffmpeg/portable.js";
import { fixture } from "../commands/helpers.js";

test("bundled ffmpeg resolves zoompan image-size aliases", async () => {
  const pixel = new Uint8Array([12, 34, 56, 255]);
  const fs = await fixture({ "input.rgba": pixel });
  const shell = new Shell({ fs, cwd: "/work" }).use(ffmpegCommands({ limits: {
    maxPixelsPerFrame: 160 * 120, maxFrames: 2, maxMemoryBytes: 1024 * 1024
  } }));
  try {
    const result = await shell.exec("ffmpeg -v error -f rawvideo -pix_fmt rgba -s 1x1 -i input.rgba -vf zoompan=s=qqvga:d=1 -pix_fmt rgba -f rawvideo output.rgba");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/output.rgba")), Buffer.alloc(160 * 120 * 4, pixel));
  } finally { await shell.dispose(); }
});
