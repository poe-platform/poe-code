import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import references from "./fixtures/ffmpeg-scale-yuv444.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs, including both frames and all planes.
// The bundled scaler matches default rounding for 420P and -cpuflags 0 for 422P.
for (const reference of references) for (const format of ["yuv420p", "yuv422p"] as const) {
  test(`bundled ffmpeg halves YUV444 into ${reference.size}x${reference.size} ${format}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(reference.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size",
        `${reference.size * 2}x${reference.size * 2}`, "-framerate", "4", "-i", "/in",
        "-vf", "scale=iw/2:ih/2", "-fps_mode", "passthrough", "-pix_fmt", format,
        "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = Buffer.from(reference[format], "hex");
    const lumaBytes = reference.size ** 2;
    const chromaBytes = lumaBytes / (format === "yuv420p" ? 4 : 2);
    const frameBytes = lumaBytes + 2 * chromaBytes;
    assert.equal(output.length, frameBytes * 2);
    for (let frame = 0; frame < 2; frame++) {
      let offset = frame * frameBytes;
      for (const [plane, length] of [["Y", lumaBytes], ["U", chromaBytes], ["V", chromaBytes]] as const) {
        assert.deepEqual(output.subarray(offset, offset + length), expected.subarray(offset, offset + length),
          `frame ${frame} plane ${plane}`);
        offset += length;
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
  });
}
