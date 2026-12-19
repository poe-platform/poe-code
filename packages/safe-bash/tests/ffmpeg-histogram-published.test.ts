import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete two-frame RGB24 outputs recorded with FFmpeg 5.1.4 WebAssembly.
for (const [format, inputHex, expected] of [
  ["yuv444p", "001f3e5d7c9bba001f3e5d7c9bba001f2b4a6988a7c6e52b4a6988a7c6e52b4a567594b3d2f110567594b3d2f11056751d3c5b7a99b8d71d3c5b7a99b8d71d3c486786a5c4e302486786a5c4e30248677392b1d0ef0e2d7392b1d0ef0e2d7392",
    "f4f90f88655d0cb50c1a783793f60009f3eb423b866537d374ef23edf18a0ef1"],
  ["yuv420p", "001f3e5d7c9bba001f3e5d7c9bba001f2b4a6988567594b31d3c5b7a99b8d71d3c5b7a99b8d71d3c486786a57392b1d0",
    "0819fe0799a17bad9b11c5cc3ccf2381642093e95b50d738b8e029b99945a235"]
] as const) {
  test(`bundled histogram counts native ${format} planes and renders YUV scales`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(inputHex, "hex");
    try {
      await writeFuseFile(fs, "/in", input);
      const stderr: Uint8Array[] = [];
      const context = { command: "ffmpeg", fs, cwd: "/", env: {}, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
        signal: AbortSignal.timeout(10000) };
      const args = ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format, "-video_size", "4x4", "-framerate", "4", "-i", "/in"];
      const result = await createFfmpegCommand().execute({ ...context,
        args: [...args, "-vf", "histogram", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"] });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, 2 * 256 * 636 * 3);
      assert.equal(createHash("sha256").update(output).digest("hex"), expected);
      const control = await createFfmpegCommand().execute({ ...context,
        args: [...args, "-vf", "null", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/control"] });
      assert.equal(control.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).toString(), "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/control")), input);
    } finally { await fs.destroy(); }
  });
}

test("bundled histogram preserves the recorded RGB defaults", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.alloc(2 * 32 * 24 * 3);
  for (let t = 0; t < 2; t++) {
    for (let y = 0; y < 24; y++) {
      for (let x = 0; x < 32; x++) {
        input.set([(7 * x + 3 * y + 87 * t) % 256, (2 * x + 9 * y + 53 * t) % 256,
          (4 * x + 11 * y + 23 * t) % 256], ((t * 24 + y) * 32 + x) * 3);
      }
    }
  }
  try {
    await writeFuseFile(fs, "/in", input);
    const stderr: Uint8Array[] = [];
    const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs, cwd: "/", env: {}, stdin: toByteSource(""),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "32x24", "-framerate", "5", "-i", "/in",
        "-vf", "histogram", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      signal: AbortSignal.timeout(10000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), "");
    const output = await readFuseFile(fs, "/out");
    const frameBytes = 256 * 636 * 3;
    assert.equal(output.length, 2 * frameBytes);
    // Existing native RGB reference frames, independent of the YUV regression.
    for (const [i, expected] of ["c52473e231355c29c81089f790dd4a6b", "d001c9e93e5a7b9969a4cd830a50dcec"].entries()) {
      assert.equal(createHash("md5").update(output.subarray(i * frameBytes, (i + 1) * frameBytes)).digest("hex"), expected);
    }
  } finally { await fs.destroy(); }
});
