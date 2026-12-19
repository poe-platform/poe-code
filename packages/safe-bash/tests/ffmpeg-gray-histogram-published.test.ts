import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const gray = Buffer.from("001f3e5d7c9bba001f3e5d7c9bba001f1d3c5b7a99b8d71d3c5b7a99b8d71d3c", "hex");

// FFmpeg 8 preserves gray's full range through histogram's YUV output. The
// explicit TV-to-PC conversion also checks the recorded FFmpeg 5 RGB24 output.
for (const [filter, format, channels, hash] of [
  ["histogram", "rgb24", 3, "bc2b95e91f682c93e3c5322ee5a02bcbdc0c68fc6f99c7835ff2634344366b6b"],
  ["histogram", "rgba", 4, "bc2b95e91f682c93e3c5322ee5a02bcbdc0c68fc6f99c7835ff2634344366b6b"],
  ["histogram,scale=in_range=tv:out_range=pc", "rgb24", 3,
    "fd8cb87c7d9da215c5e96bebadbac13c92437c972c4b71cf70b48dc54dbb886e"]
] as const) {
  test(`bundled gray histogram emits two single-panel ${format} frames through ${filter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", gray);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "4x4", "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 2 * 256 * 212 * channels);
      const rgb = channels === 4 ? output.filter((_, i) => i % 4 !== 3) : output;
      assert.equal(createHash("sha256").update(rgb).digest("hex"), hash);
      if (channels === 4) assert.ok(output.every((value, i) => i % 4 !== 3 || value === 255));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), gray);
    } finally { await fs.destroy(); }
  });
}

// Recorded native RGB defaults: three 256x212 panels for each 32x24 frame.
for (const format of ["rgb24", "gbrp"]) {
  test(`bundled ${format} histogram retains all three panels and both frames`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.alloc(2 * 32 * 24 * 3);
    for (let frame = 0; frame < 2; frame++) {
      for (let y = 0; y < 24; y++) {
        for (let x = 0; x < 32; x++) {
          const pixel = y * 32 + x;
          const values = [(7 * x + 3 * y + 87 * frame) % 256, (2 * x + 9 * y + 53 * frame) % 256,
            (4 * x + 11 * y + 23 * frame) % 256];
          for (let channel = 0; channel < 3; channel++) {
            const offset = format === "rgb24" ? pixel * 3 + channel : (channel + 2) % 3 * 32 * 24 + pixel;
            input[frame * 32 * 24 * 3 + offset] = values[channel]!;
          }
        }
      }
    }
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", format,
          "-video_size", "32x24", "-framerate", "5", "-i", "/in", "-vf", "histogram",
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = await readFuseFile(fs, "/out");
      const frameBytes = 256 * 636 * 3;
      assert.equal(output.length, 2 * frameBytes);
      for (const [frame, hash] of ["c52473e231355c29c81089f790dd4a6b", "d001c9e93e5a7b9969a4cd830a50dcec"].entries()) {
        assert.equal(createHash("md5").update(output.subarray(frame * frameBytes, (frame + 1) * frameBytes)).digest("hex"), hash);
      }
    } finally { await fs.destroy(); }
  });
}
