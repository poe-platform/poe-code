import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 reference: threshold=32 counts Y=16 but excludes Y=32.
// Saturated chroma exposes RGB round trips; varying alpha must not affect luma.
const frames = [0, 1].map(frame => Buffer.concat([
  Buffer.from(Array.from({ length: 16 }, (_, pixel) => frame === 1 && pixel >= 8 ? 32 : 16)),
  Buffer.alloc(16, 16), Buffer.alloc(16, 240)
]));

for (const format of ["yuva444p", "yuva420p", "yuv444p"]) {
  for (const mode of ["print", "select"]) {
    test(`bundled blackframe measures retained ${format} luma for metadata=${mode}`, async () => {
      const input = Buffer.concat(frames.map((frame, index) => Buffer.concat([
        format === "yuva420p"
          ? Buffer.concat([frame.subarray(0, 16), Buffer.alloc(4, 16), Buffer.alloc(4, 240)])
          : frame,
        format === "yuv444p" ? Buffer.alloc(0)
          : Buffer.from(Array.from({ length: 16 }, (_, pixel) => (17 * pixel + 31 * index) % 256))
      ])));
      const fs = createMemoryFuseFileSystem();
      let stderr = "";
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", fs,
          args: ["-v", "info", "-f", "rawvideo", "-pixel_format", format,
            "-video_size", "4x4", "-framerate", "2", "-i", "/in", "-vf",
            `blackframe=amount=${mode === "print" ? 0 : 75}:threshold=32,metadata=${mode}:key=lavfi.blackframe.pblack`,
            "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
          cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const metadata = stderr.split("\n")
          .filter(line => line.includes("lavfi.blackframe.pblack="))
          .map(line => line.slice(line.indexOf("lavfi.blackframe.pblack=")));
        assert.deepEqual(metadata, mode === "print"
          ? ["lavfi.blackframe.pblack=100", "lavfi.blackframe.pblack=50"] : []);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")),
          mode === "print" ? Buffer.concat(frames) : frames[0]);
      } finally {
        await fs.destroy();
      }
    });
  }
}
