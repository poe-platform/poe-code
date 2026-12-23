import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/framestep-setpts-clock.json" with { type: "json" };

// Native-recorded output retains encoder ticks and packet durations, not just
// presentation times: a coarser clock can hide an incorrect duration in seconds.
for (const { filter, pixelFormat, encoderTimeBase, framecrc } of fixture.cases) {
  it(`${filter} preserves the ${pixelFormat} encoder clock (${encoderTimeBase ?? "auto"})`, async () => {
    const channels = pixelFormat === "rgb24" ? 3 : 1;
    const input = Buffer.from(Array.from({ length: 9 * 4 * 4 * channels }, (_, index) => {
      const pixel = Math.floor(index / channels);
      return (Math.floor(pixel / 16) * 23 + pixel % 4 * 11
        + Math.floor(pixel / 4) % 4 * 17 + index % channels * 53) % 256;
    }));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", pixelFormat,
        "-video_size", "4x4", "-framerate", "6", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", "framecrc",
        ...(encoderTimeBase ? ["-enc_time_base", encoderTimeBase] : []), "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out", "utf8") as string;
    // Only the software identification differs from the native reference.
    assert.equal(output.slice(output.indexOf("\n") + 1), framecrc);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
