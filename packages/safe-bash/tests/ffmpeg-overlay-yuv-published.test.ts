import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete four-frame recordings from FFmpeg 5.1.4 WASM, including 444 -> 420
// -> 444 chroma resampling. The byte ramps reproduce both recorded inputs.
for (const [size, pixelFormat, hash] of [
  [16, "yuv420p", "559baa59e33ec93241e9eafa0300596dfac118426b7c5079875f79083906c6ce"],
  [16, "yuv444p", "26adde04ddbce05f9c6b8522ca238d16d8d29d35661fdb4921415271737be916"],
  [32, "yuv420p", "57dc66fd407ebef78d5ea2d2e06b8e4186a7af28f694663ebec1324f44fc57ff"],
  [32, "yuv444p", "5bcfa4ff1f295ff5c2ee1eee8ee4218db388e0c9d9233cc226b5ce319cd3b0f2"]
] as const) {
  it(`bundled overlay preserves native ${size}x${size} ${pixelFormat} planes`, async () => {
    const frameSize = size * size * (pixelFormat === "yuv420p" ? 1.5 : 3);
    const main = Buffer.from(Array.from({ length: frameSize * 4 }, (_, i) => (42 + i * 13) % 256));
    const upper = Buffer.from(main.map(value => 255 - value));
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/second", upper);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y",
          "-f", "rawvideo", "-pixel_format", pixelFormat, "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/in",
          "-f", "rawvideo", "-pixel_format", pixelFormat, "-video_size", `${size}x${size}`, "-framerate", "4", "-i", "/second",
          "-filter_complex", "[0:v][1:v]overlay=0:0[out]", "-map", "[out]",
          "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, frameSize * 4);
      assert.equal(output[0], 213);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash);
      if (pixelFormat === "yuv420p") assert.deepEqual(output, upper);
      for (let frame = 0; frame < 4; frame++) {
        const start = frame * frameSize;
        assert.deepEqual(output.subarray(start, start + size * size), upper.subarray(start, start + size * size));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/second")), upper);
    } finally { await fs.destroy(); }
  });
}
