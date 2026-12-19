import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const [rate, offset, overlayCount, position, xs, ys] of [
  [4, 0, 3, "x=t*4:y=2", [0, 1, 2], [2, 2, 2]],
  [2, 0, 1, "x=2:y=t*4", [2, 2, 2], [0, 2, 4]],
  [4, 0.5, 1, "x=t*4:y=2", [2, 3, 4], [2, 2, 2]]
] as const) {
  it(`overlay evaluates ${position} at ${rate} fps with a ${offset}s main timestamp offset`, async () => {
    const main = Buffer.from(Array.from({ length: 3 * 16 * 12 * 3 }, (_, i) => (17 * i + 11) % 256));
    // Single-frame secondary cases keep its PTS at zero as the main clock advances.
    const overlay = Buffer.from(Array.from({ length: overlayCount * 4 * 4 * 3 }, (_, i) => (5 * i + 1) % 256));
    const volume = Volume.fromJSON({ "/main": main, "/overlay": overlay });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x12",
        "-framerate", String(rate), "-itsoffset", String(offset), "-i", "/main",
        "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4", "-framerate", "4", "-i", "/overlay",
        "-filter_complex", `[0:v][1:v]overlay=${position}:format=rgb[out]`, "-map", "[out]",
        "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const expected = Buffer.from(main);
    for (let frame = 0; frame < 3; frame++) {
      for (let row = 0; row < 4; row++) {
        const start = (Math.min(frame, overlayCount - 1) * 4 + row) * 12;
        expected.set(overlay.subarray(start, start + 12),
          (frame * 16 * 12 + (ys[frame]! + row) * 16 + xs[frame]!) * 3);
      }
    }
    assert.deepEqual(volume.readFileSync("/out"), expected);
    assert.deepEqual(volume.readFileSync("/main"), main);
    assert.deepEqual(volume.readFileSync("/overlay"), overlay);
  });
}
