import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 5.1.4 WASM: conditional deletion preserves all five 8x8 gray
// frames at 5 fps and removes score=123 only when the comparison matches.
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

for (const [options, removed] of [
  ["key=score:value=123:function=same_str", true],
  ["key=score:value=125:function=same_str", false],
  ["key=score:value=12:function=starts_with", true],
  ["key=score:value=23:function=starts_with", false],
  ["key=score:value=23:function=ends_with", true],
  ["key=score:value=12:function=ends_with", false],
  ["key=score:value=123.0:function=equal", true],
  ["key=score:value=124:function=equal", false],
  ["key=score:value=123:function=expr:expr=VALUE1-VALUE2", false],
  ["key=score:value=122:function=expr:expr=VALUE1-VALUE2", true],
  ["key=score", true],
  ["key=score:value=123", true],
  ["key=score:value=125", false],
  ["key=missing:value=123:function=same_str", false]
] as const) {
  it(`conditionally deletes video metadata with ${options}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "8x8", "-framerate", "5", "-i", "/in", "-vf",
          `metadata=mode=add:key=score:value=123,metadata=mode=delete:${options},metadata=mode=print:file=/tags`,
          "-vsync", "0", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), removed ? "" : report);
    } finally {
      await fs.destroy();
    }
  });
}
