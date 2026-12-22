import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 / libvmaf 3.0.0 scores for quantized luma.
test("bundled libvmaf writes per-frame JSON and preserves distorted video", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reference = Buffer.alloc(3 * 128 * 128 * 3 / 2);
  const input = Buffer.alloc(reference.length);
  let offset = 0;
  for (let frame = 0; frame < 3; frame++) {
    for (let plane = 0; plane < 3; plane++) {
      const size = plane === 0 ? 128 : 64;
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const value = 16 + (13 * x + 7 * y + 29 * frame + 43 * plane) % 220;
        reference[offset] = value;
        input[offset++] = plane === 0 ? 32 * Math.floor(value / 32) + 16 : value;
      }
    }
  }
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/ref", reference);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
      "-video_size", "128x128", "-framerate", "4", "-i", "/in",
      "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "128x128", "-framerate", "4", "-i", "/ref",
      "-filter_complex", "[0:v][1:v]libvmaf=n_threads=1:log_fmt=json:log_path=/result[v]",
      "-map", "[v]", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  const log = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/result"))) as {
    frames: { frameNum: number; metrics: { vmaf: number } }[];
  };
  assert.deepEqual(log.frames.map(frame => frame.frameNum), [0, 1, 2]);
  for (const [index, expected] of [92.746193, 100, 100].entries()) {
    assert.ok(Math.abs(log.frames[index]!.metrics.vmaf - expected) < 0.0001);
  }
});
