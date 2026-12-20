import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const yuvFrames = [0, 1].map(frame => Buffer.concat([
  Buffer.alloc(8, 16), Buffer.alloc(8, frame === 0 ? 16 : 32),
  Buffer.alloc(16, 16), Buffer.alloc(16, 240)
]));
const yuv = Buffer.concat(yuvFrames);
const yuva = Buffer.concat(yuvFrames.map((planes, frame) => Buffer.concat([
  planes, Buffer.from(Array.from({ length: 16 }, (_, i) => (17 * i + 31 * frame) % 256))
])));

// FFmpeg 7.0.2 preserves these saturated YUV samples exactly when dropping alpha.
for (const [inputFormat, outputFormat, input, expected] of [
  ["yuva444p", "yuv444p", yuva, yuv],
  ["yuva444p", "yuva444p", yuva, yuva],
  ["yuv444p", "yuv444p", yuv, yuv]
] as const) {
  it(`bundled ffmpeg preserves native planes for null ${inputFormat} to ${outputFormat}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", inputFormat,
          "-video_size", "4x4", "-framerate", "2", "-i", "/in", "-vf", "null",
          "-fps_mode", "passthrough", "-pix_fmt", outputFormat, "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally {
      await fs.destroy();
    }
  });
}
