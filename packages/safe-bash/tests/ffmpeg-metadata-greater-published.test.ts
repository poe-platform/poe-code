import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 WASM output: greater keeps equal float values.
const input = Buffer.from(Array.from({ length: 320 }, (_, i) => i % 256));
const tags = "frame:0    pts:0       pts_time:0\nscore=3\n"
  + "frame:1    pts:1       pts_time:0.2\nscore=3\n"
  + "frame:2    pts:2       pts_time:0.4\nscore=3\n"
  + "frame:3    pts:3       pts_time:0.6\nscore=3\n"
  + "frame:4    pts:4       pts_time:0.8\nscore=3\n";

for (const [value, keep] of [
  ["2", true], ["3", true], ["3.0", true], ["3.00000001", true], ["4", false]
] as const) {
  it(`selects video metadata score=3 with greater value=${value}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x8",
          "-framerate", "5", "-i", "/in", "-vf",
          `metadata=mode=add:key=score:value=3,metadata=mode=select:key=score:value=${value}:function=greater,metadata=mode=print:file=/tags:direct=0`,
          "-vsync", "0", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), keep ? input : Buffer.alloc(0));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), keep ? tags : "");
    } finally {
      await fs.destroy();
    }
  });
}
