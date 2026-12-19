import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete FFmpeg 5.1.4 WASM recordings. The n7.0.2 vf_datascope.c
// pick_color8, filter_mono, filter_color and draw_text bodies preserve the same behavior.
for (const [inputFormat, filter, outputFormat, length, hash] of [
  ["rgb24", "datascope=s=160x120:mode=color", "rgb24", 57600,
    "5c24d292db6f9137a2d721c924a421fa251519a2599a612ad986ca0e5b092ac7"],
  ["yuv444p", "datascope=s=160x120:mode=color", "rgb24", 57600,
    "d998b9773784c709ffe541f994ca9caef57cc39804a25eb7bd38a01bc2d47179"],
  ["yuv444p", "datascope=s=160x120", "rgb24", 57600,
    "e2202e7de0d3599ca9c93cad18357cf67ddeb3e412ce2f9bd3ab53bbff78ff5e"],
  ["yuv444p", "datascope=s=160x120", "yuv444p", 57600,
    "46320130edd26733f3f0f10540ba51600e3a42da09ffc0ecb5e6dfb00c5b753a"],
  ["rgb24", "datascope=s=160x120", "rgb24", 57600,
    "e2202e7de0d3599ca9c93cad18357cf67ddeb3e412ce2f9bd3ab53bbff78ff5e"],
  ["yuv444p", "null", "yuv444p", 2304,
    "f42fd2964a2fcd5c0b19c2d732b9a1313b6d460518f3d5b9d4b33fd6ac5b0451"]
] as const) {
  it(`bundled ${filter} preserves ${inputFormat} samples in ${outputFormat} output`, async () => {
    const input = Buffer.alloc(32 * 24 * 3);
    for (let channel = 0; channel < 3; channel++) {
      for (let y = 0; y < 24; y++) for (let x = 0; x < 32; x++) {
        const pixel = y * 32 + x;
        input[inputFormat === "yuv444p" ? channel * 32 * 24 + pixel : pixel * 3 + channel] =
          (x * 7 + y * 11 + channel * 71) % 256;
      }
    }
    const fs = createMemoryFuseFileSystem();
    const errors: Uint8Array[] = [];
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", inputFormat,
          "-video_size", "32x24", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", outputFormat,
          "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.equal(Buffer.concat(errors).toString(), "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, length);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      if (filter === "null") assert.deepEqual(Buffer.from(output), input);
    } finally { await fs.destroy(); }
  });
}
