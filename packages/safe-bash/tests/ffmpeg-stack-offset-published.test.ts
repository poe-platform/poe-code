import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-stack-offset.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: eight main frames at 4 fps, five secondary frames
// at 3 fps. Both offsets quantize to one secondary tick. At tick 12 in the
// 1/12 clock, A4 and B2 must advance together and produce just one picture.
for (const stack of fixture.stacks) {
  for (const offset of ["0.333333", "0.333334"]) {
    for (const shortest of [0, 1]) {
      test(`bundled ${stack.filter} coalesces updates at offset ${offset}, shortest=${shortest}`, async () => {
        const count = shortest ? 9 : 10;
        for (const mux of ["rawvideo", "framecrc"]) {
          const fs = createMemoryFuseFileSystem();
          try {
            const input = Buffer.from(fixture.inputHex, "hex");
            const secondary = Buffer.from(stack.secondHex, "hex");
            await writeFuseFile(fs, "/in", input);
            await writeFuseFile(fs, "/in2", secondary);
            let stderr = "";
            const result = await createFfmpegCommand().execute({
              command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
              args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray",
                "-video_size", "8x6", "-framerate", "4", "-i", "/in",
                "-itsoffset", offset, "-f", "rawvideo", "-pixel_format", "gray",
                "-video_size", stack.secondSize, "-framerate", "3", "-i", "/in2",
                "-filter_complex", `[0:v][1:v]${stack.filter}=inputs=2:shortest=${shortest}[o]`,
                "-map", "[o]", "-enc_time_base", "1:12", "-fps_mode", "passthrough",
                "-pix_fmt", "gray", "-bitexact", "-f", mux, "/out"],
              stdin: (async function* () {})(), stdout: { async write() {} },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
            });
            assert.equal(result.exitCode, 0, stderr);
            // The shortest recording ends one frame earlier; all earlier bytes
            // and packet rows are identical to the default EOF recording.
            const expected = mux === "rawvideo"
              ? Buffer.from(stack.rawHex, "hex").subarray(0, count * 72)
              : Buffer.from(stack.framecrc.split("\n").slice(0, 5 + count).join("\n") + "\n");
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, mux);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
            assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), secondary);
          } finally {
            await fs.destroy();
          }
        }
      });
    }
  }
}
