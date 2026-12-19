import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Three RGB24 frames; the x=6, y=2 row copies agree with recorded FFmpeg WASM output.
for (const [position, xs, ys] of [
  ["x=6:y=2", [6, 6, 6], [2, 2, 2]],
  ["x='mod(main_w,10)':y=2", [6, 6, 6], [2, 2, 2]],
  ["x='mod(16,10)':y=2", [6, 6, 6], [2, 2, 2]],
  ["'mod(main_w,10)':2", [6, 6, 6], [2, 2, 2]],
  ["x=6:y='mod(main_h,10)'", [6, 6, 6], [2, 2, 2]],
  ["x='mod(mod(main_w,10),4)':y=2", [2, 2, 2], [2, 2, 2]],
  ["x=mod(main_w\\,10):y=2", [6, 6, 6], [2, 2, 2]],
  ["x='mod(t*4,2)':y=2", [0, 1, 0], [2, 2, 2]],
  ["x='mod(main_w)':y=2", null, null],
  [`x='${"mod(".repeat(66)}16${",10)".repeat(66)}':y=2`, null, null]
] as const) {
  it(`overlay preserves commas in ${position}`, async () => {
    const main = Buffer.from(Array.from({ length: 3 * 16 * 12 * 3 }, (_, i) => (17 * i + 11) % 256));
    const overlay = Buffer.from(Array.from({ length: 3 * 4 * 4 * 3 }, (_, i) => (5 * i + 1) % 256));
    const volume = Volume.fromJSON({ "/in": main, "/small": overlay, "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x12",
        "-framerate", "4", "-i", "/in",
        "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4", "-framerate", "4", "-i", "/small",
        "-filter_complex", `[0:v][1:v]overlay=${position}:format=rgb[out]`, "-map", "[out]",
        "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.deepEqual(volume.readFileSync("/in"), main);
    assert.deepEqual(volume.readFileSync("/small"), overlay);
    if (xs === null || ys === null) {
      assert.equal(result.exitCode, 1);
      assert.ok(stderr.includes(position.includes("mod(mod(") ? "overlay: expression is too deeply nested" : "overlay: invalid"), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
      return;
    }
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const expected = Buffer.from(main);
    for (let frame = 0; frame < 3; frame++) {
      for (let row = 0; row < 4; row++) {
        const start = frame * 48 + row * 12;
        expected.set(overlay.subarray(start, start + 12),
          (frame * 16 * 12 + (ys[frame]! + row) * 16 + xs[frame]!) * 3);
      }
    }
    assert.deepEqual(volume.readFileSync("/out"), expected);
  });
}
