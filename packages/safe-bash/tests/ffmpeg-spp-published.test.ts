import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output for four moving gray rectangles at 4 fps.
test("bundled spp retains native forward-DCT rounding through EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from("eJzt0LENAAAMwrD+f1nP6gUVIxIkq7fM+NsnHG/w+tQfHE/2+tQfHE/2+tQfHE92WwfGDJfb", "base64"));
  const expected = inflateSync(Buffer.from("eJztluEKgCAMhHfv/2DqW5VGSKWbKDjJ3S/h81Ys10mkL1+RceM7cHVhYAP4DZCKRyz1h+PRH1y/P1Y41y50+43vzoXzhzLOflDDoFTV61tIQn8m8NInWun9jP+ZKwokZviEX4z34ZvAD871DwLn/ekGwua/9Hzj2ryYwFP81/yw9VG5AdxwIPsblYf8rQNmvpf3", "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "32x32", "-framerate", "4", "-i", "/in", "-vf", "spp=quality=2:qp=3",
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
