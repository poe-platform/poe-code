import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: null and stream copy preserve these grayf32le bytes.
// The 5x3 ramp repeats to fill wider frames and includes both luma endpoints.
for (const frames of [1, 3]) {
  for (const width of [4, 5, 7]) {
    for (const copy of [false, true]) {
      it(`bundled ffmpeg retains ${frames} grayf32le ${width}x3 frames through ${copy ? "copy" : "null"} to a file`, async () => {
        const input = Buffer.alloc(width * 3 * frames * 4);
        for (let pixel = 0; pixel < input.length / 4; pixel++) {
          input.writeFloatLE((pixel % (15 * frames)) % 17 / 16, pixel * 4);
        }
        const fs = createMemoryFuseFileSystem();
        let stderr = "";
        try {
          await writeFuseFile(fs, "/in.raw", input);
          const result = await createFfmpegCommand().execute({
            args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "grayf32le",
              "-video_size", `${width}x3`, "-framerate", "25", "-i", "/in.raw",
              ...(copy ? ["-c:v", "copy"] : ["-vf", "null", "-pix_fmt", "grayf32le"]),
              "-f", "rawvideo", "/out.raw"],
            command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stderr, "");
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), input);
          assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
        } finally {
          await fs.destroy();
        }
      });
    }
  }
}
