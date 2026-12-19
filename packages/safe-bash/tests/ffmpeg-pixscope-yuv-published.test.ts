import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete FFmpeg 5.1.4 WASM recordings; pixscope sampling and drawing are
// unchanged in n7.0.2. Generate the 640x480 source in memory for each format.
for (const [inputFormat, filter, outputFormat, hash] of [
  ["yuv444p", "pixscope", "yuv444p", "e75fcf896aa7bf10ea424341f0b0f55341afcc0f24fce5b591b1768fee12504f"],
  ["yuv444p", "pixscope=w=3:h=3:o=0.25", "yuv444p", "b7bf46c424162738d8c55ba0105caecb335eb720b0ce796f9434bcedd9981d9c"],
  ["yuv444p", "pixscope", "rgb24", "b7422ae8aeadaab84a9d4841b4e3bf6713dbf174cef7029bddbad3083b149663"],
  ["yuv444p", "pixscope=w=3:h=3:o=0.25", "rgb24", "bfa81cba5fe276fb7915481ccff1668f57cfb3d2134d5b3068fadce243aa66fb"],
  ["rgb24", "pixscope", "rgb24", "7a9d5b5e4ba0f2ed638029b03a9ac30732c14d6031949e32c81a0ca021fe4399"],
  ["rgb24", "pixscope=w=3:h=3:o=0.25", "rgb24", "b974c7ce21f2ccd6dad71651c051c2331d6af80167cbe6bbdd071f9139ddcf78"],
  ["yuv444p", "null", "yuv444p", "e0b5ee38e2e2945f4a63198078df6970823258d811491c8e8f3ebd30087d0be4"]
] as const) {
  test(`bundled ${filter} preserves native samples from ${inputFormat} to ${outputFormat}`, async () => {
    const width = 640, height = 480, pixels = width * height;
    const input = Buffer.alloc(pixels * 3);
    for (let c = 0; c < 3; c++) for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      input[inputFormat === "rgb24" ? pixel * 3 + c : c * pixels + pixel] = (x * 7 + y * 11 + c * 71) % 256;
    }
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", inputFormat,
          "-video_size", "640x480", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", outputFormat, "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, input.length);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      if (outputFormat === "yuv444p") {
        if (filter === "null") assert.deepEqual(output, input);
        else for (let c = 0; c < 3; c++) for (let y = 0; y < height; y++) {
          // The panel starts at x=340 and the sample outline is near x=319.
          // Every sample in the left 300 columns must remain untouched.
          const start = c * pixels + y * width;
          assert.deepEqual(output.subarray(start, start + 300), input.subarray(start, start + 300));
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}
