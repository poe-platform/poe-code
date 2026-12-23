import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output for twelve constant 16x16 gray frames at 6 fps.
const inputPixels = [16, 34, 52, 70, 88, 106, 124, 142, 160, 178, 196, 214];
for (const sample of [
  { rate: 2, pixels: [16, 34, 52, 106, 160, 214], drops: 6, duplicates: 0, seconds: 3 },
  { rate: 6, pixels: inputPixels, drops: 0, duplicates: 0, seconds: 2 },
  { rate: 12, pixels: inputPixels.flatMap(pixel => [pixel, pixel]), drops: 0, duplicates: 12, seconds: 2 }
]) {
  test(`bundled FFmpeg reports CFR progress at ${sample.rate} fps`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const stdout: Buffer[] = [];
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-nostats", "-progress", "pipe:2", "-f", "rawvideo",
        "-pixel_format", "gray", "-video_size", "16x16", "-framerate", "6", "-i", "pipe:0",
        "-r", String(sample.rate), "-fps_mode", "cfr", "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () { yield Buffer.concat(inputPixels.map(pixel => Buffer.alloc(256, pixel))); })(),
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.concat(stdout), Buffer.concat(sample.pixels.map(pixel => Buffer.alloc(256, pixel))));
    const progress = Object.fromEntries(stderr.trim().split("\n").map(line => line.split("=")));
    assert.equal(progress.frame, String(sample.pixels.length));
    assert.equal(progress.total_size, String(sample.pixels.length * 256));
    assert.equal(progress.drop_frames, String(sample.drops));
    assert.equal(progress.dup_frames, String(sample.duplicates));
    assert.equal(progress.out_time_us, String(sample.seconds * 1_000_000));
    assert.equal(progress.out_time_ms, progress.out_time_us);
    assert.equal(progress.out_time, `00:00:0${sample.seconds}.000000`);
    assert.equal(progress.progress, "end");
    assert.equal(reserved, 0);
  });
}
