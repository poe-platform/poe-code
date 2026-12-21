import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 preserves the main input and reports SSIM360 1 for these identical,
// nonconstant gray equirectangular inputs at equal frame rates and frame counts.
// Only linear scores are qualified; derived dB values are excluded.
for (const [width, height, count] of [[64, 32, 4]] as const) {
  test(`bundled ssim360 preserves ${width}x${height} gray across ${count} frames`, async t => {
    const input = Uint8Array.from({ length: width * height * count }, (_, i) =>
      (13 * (i % width) + 29 * (Math.floor(i / width) % height) + 37 * Math.floor(i / (width * height))) % 256);
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/in2", input);
    const options = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`, "-framerate", "4"];
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", ...options, "-i", "/in", ...options, "-i", "/in2",
        "-filter_complex", "[0:v][1:v]ssim360[out]", "-map", "[out]", "-fps_mode", "passthrough",
        "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), input);
    assert.ok(stderr.includes("SSIM360 Y:1.000000"), stderr);
    assert.ok(stderr.includes("All:1.000000"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.deepEqual(await readFuseFile(fs, "/in2"), input);
    assert.equal(reserved, 0);
  });
}
