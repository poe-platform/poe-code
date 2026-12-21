import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg holds YUVA444P chroma by value across frames", async () => {
  const input = Buffer.from(Array.from({ length: 768 }, (_, offset) => {
    const pixel = offset % 48;
    return (13 * (pixel % 8) + 29 * Math.floor(pixel / 8) +
      37 * Math.floor(offset / 192) + 53 * (Math.floor(offset / 48) % 4)) % 256;
  }));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p", "-video_size", "8x6",
        "-framerate", "4", "-i", "/in", "-vf", "hsvhold=hue=-180:sat=-0.5:val=0.25:similarity=0.25:blend=0",
        "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, input.length);
    // Recorded FFmpeg 7.0.2 output includes unmodified Y/alpha and ordered frames.
    assert.equal(createHash("sha256").update(output).digest("hex"), "85f6dc203f375a098339d3bc2b834a306909796a894952ea1ce3bdabae62cf9a");
  } finally { await fs.destroy(); }
});
