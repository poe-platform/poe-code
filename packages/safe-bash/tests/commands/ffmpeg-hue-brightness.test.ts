import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

test("bundled ffmpeg evaluates hue brightness per incoming frame", async t => {
  // Recorded FFmpeg 5.1.4 Wasm bytes: three 4x2 YUV420 frames at 4 fps.
  const input = Buffer.from("003c86de44b83aca47838eca1d59a3fb61d557e764a0abe73a76c0187ef2740481bdc804", "hex");
  const expected = Buffer.from("003c86de44b83aca808080801f5ba5fd63d759e9808080803f7bc51d83f7790980808080", "hex");
  const fs = await fixture({ "/in": input });
  t.after(() => fs.destroy());
  for (const expression of ["n/10", "t*0.4"]) {
    const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
      "-video_size", "4x2", "-framerate", "4", "-i", "/in", "-vf", `hue=s=0:b='${expression}'`,
      "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
    { fs, cwd: "/", commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, expression);
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
});
