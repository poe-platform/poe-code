import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 WASM output: five 8x8 gray frames at 5 fps,
// metadata=add:key=score:value=123 followed by starts_with selection.
const input = Buffer.from(Array.from({ length: 320 }, (_, i) => i % 256));
const report = `frame:0    pts:0       pts_time:0
score=123
frame:1    pts:1       pts_time:0.2
score=123
frame:2    pts:2       pts_time:0.4
score=123
frame:3    pts:3       pts_time:0.6
score=123
frame:4    pts:4       pts_time:0.8
score=123
`;

for (const [key, value, keep] of [
  ["score", "12", true],
  ["score", "23", false],
  ["score", "123", true],
  ["score", "1234", false],
  ["score", "", true],
  ["score", undefined, true],
  ["missing", "", false]
] as const) {
  it(`selects video metadata prefix ${String(value)} on ${key}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "8x8", "-framerate", "5", "-i", "/in", "-vf",
          `metadata=mode=add:key=score:value=123,metadata=mode=select:key=${key}`
            + (value === undefined ? "" : `:value=${value}`)
            + ":function=starts_with,metadata=mode=print:file=/tags",
          "-vsync", "0", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), keep ? input : Buffer.alloc(0));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), keep ? report : "");
    } finally {
      await fs.destroy();
    }
  });
}
