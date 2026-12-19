import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 outputs for five 8x8 grayscale frames at 5 fps.
const input = Buffer.from(Array.from({ length: 320 }, (_, i) => i % 256));
const tags = "frame:0    pts:0       pts_time:0\nscore=123\n"
  + "frame:1    pts:1       pts_time:0.2\nscore=123\n"
  + "frame:2    pts:2       pts_time:0.4\nscore=123\n"
  + "frame:3    pts:3       pts_time:0.6\nscore=123\n"
  + "frame:4    pts:4       pts_time:0.8\nscore=123\n";

for (const [value, matches] of [["123.0", true], ["124", false]] as const) {
  test(`bundled ffmpeg selects numeric metadata equal to ${value}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x8",
          "-framerate", "5", "-i", "/in", "-vf",
          `metadata=mode=add:key=score:value=123,metadata=mode=select:key=score:value=${value}:function=equal,metadata=mode=print:file=/tags`,
          "-vsync", "0", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), matches ? input : Buffer.alloc(0));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), matches ? tags : "");
    } finally {
      await fs.destroy();
    }
  });
}
