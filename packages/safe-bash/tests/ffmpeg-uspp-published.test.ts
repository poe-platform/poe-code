import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output for four moving gray frames, including motion search.
test("bundled uspp preserves native pixels and all four frames through EOF", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from("eJzt0jERADAMA7HwR1ZY5ZBMPut3bT+jt4zneZ7neZ7P9Crv+g/P8zzP8zyf5VXe9R+e53me53k+y6u86z88z/M8z/N8lq/tA7LCngc=", "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "64x48", "-framerate", "4", "-i", "/in", "-vf", "uspp=quality=1:qp=3",
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const output = await readFuseFile(fs, "/out");
  assert.equal(output.length, 64 * 48 * 4);
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "2158221cf4950c9ddc9a2b8900b3dea8f5bcab811e4ee9f1b95a52f0cc86aec4");
});
