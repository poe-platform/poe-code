import assert from "node:assert/strict";
import test from "node:test";
import { readImageMetadata } from "@poe-code/image-ast/portable";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

test("bundled ffmpeg writes all frames into one animated WebP", async t => {
  const input = Buffer.from([[255, 0, 0, 255], [0, 255, 0, 128], [0, 0, 255, 255]]
    .flatMap(color => Array.from({ length: 8 }, () => color).flat()));
  const fs = await fixture({ "/in": input });
  t.after(() => fs.destroy());
  const result = await run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
    "-video_size", "4x2", "-framerate", "5", "-i", "/in", "-frames:v", "3",
    "-c:v", "libwebp_anim", "-loop", "2", "-f", "webp", "/out.webp"], {
    fs, commands: [createFfmpegCommand()]
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.partialDeepStrictEqual(readImageMetadata(await readFuseFile(fs, "/out.webp")), {
    format: "webp", width: 4, height: 2, pages: 3, delay: [200, 200, 200], loop: 2
  });
});
