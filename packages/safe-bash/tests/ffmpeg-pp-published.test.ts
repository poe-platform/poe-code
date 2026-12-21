import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output for four moving gray rectangles at 4 fps.
test("bundled pp=hb preserves recorded gray frames through EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from("eJzt0LENAAAMwrD+f1nP6gUVIxIkq7fM+NsnHG/w+tQfHE/2+tQfHE/2+tQfHE92WwfGDJfb", "base64"));
  const expected = inflateSync(Buffer.from("eJzt0LENAAAMwrD+f1nP6gUVIxIkq7fM+NsnHG/w+tQfHE/2+tQfHE/2+tQfHE92WwfGDJfb", "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", "pp=hb",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  assert.equal(output.length, 32 * 32 * 4);
  assert.equal(Buffer.compare(output, expected), 0);
});
