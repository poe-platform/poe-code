import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete FFmpeg 5.1.4 WASM recordings; vf_vectorscope's pixel algorithm is
// unchanged in n7.0.2. These generators reproduce the recorded inputs byte for byte.
for (const [width, height, frames, rate, multipliers, hash] of [
  [16, 16, 4, 4, [17, 33, 61, 7], "4b0d2f0a756fd36074183dbe1e3a8cfe5cf195bf176b5a5339660ba3bfdc4cff"],
  [32, 24, 4, 4, [17, 33, 61, 7], "dbbebe0f9779f50a11e7ad9eac97b8c315a19c485d00a8ba4ef8cfc54e9b8e03"],
  [32, 24, 6, 25, [13, 169, 71, 67], "cc6e9026e1b1093899c61ef11c59052847c6f364564543bf968377cecf4ab1b0"]
] as const) {
  it(`preserves exact YUV444P vectorscope planes for ${frames} ${width}x${height} frames`, async () => {
    const input = Buffer.alloc(width * height * 3 * frames);
    let offset = 0;
    for (let t = 0; t < frames; t++) for (let plane = 0; plane < 3; plane++) {
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        input[offset++] = (x * multipliers[0] + y * multipliers[1] + plane * multipliers[2] + t * multipliers[3]) % 256;
      }
    }
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    let reserved = 0, peakReserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs,
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peakReserved = Math.max(peakReserved, reserved);
          return () => { reserved -= bytes; };
        } },
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", `${width}x${height}`,
          "-framerate", String(rate), "-i", "/in", "-vf", "vectorscope", "-fps_mode", "passthrough",
          "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, frames * 256 * 256 * 3);
      assert.ok(peakReserved >= input.length + output.length);
      assert.equal(reserved, 0);
      assert.equal(output[0], 0, "native background luma");
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      for (let frame = 0; frame < frames; frame++) {
        const base = frame * 3 * 65536;
        for (let pixel = 0; pixel < 65536; pixel++) {
          const chroma = output[base + pixel] ? 127 : 128;
          assert.equal(output[base + 65536 + pixel], chroma);
          assert.equal(output[base + 131072 + pixel], chroma);
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    } finally { await fs.destroy(); }
  });
}

it("bundled vectorscope preserves the recorded RGB defaults", async () => {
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
    const result = await createFfmpegCommand().execute({ command: "ffmpeg", fs, cwd: "/", env: {}, stdin: (async function* () {})(),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "32x24", "-framerate", "5", "-i", "/in",
        "-vf", "vectorscope", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      signal: AbortSignal.timeout(10000) });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), "");
    const output = await readFuseFile(fs, "/out");
    const frameBytes = 256 * 256 * 3;
    assert.equal(output.length, 2 * frameBytes);
    // Existing native RGB reference frames, independent of the YUV regression.
    for (const [i, expected] of ["3875098ffd42e8ea10052bba8c475b6c", "53198e29b5a6cf40768016bdb6354718"].entries()) {
      assert.equal(createHash("md5").update(output.subarray(i * frameBytes, (i + 1) * frameBytes)).digest("hex"), expected);
    }
  } finally { await fs.destroy(); }
});
