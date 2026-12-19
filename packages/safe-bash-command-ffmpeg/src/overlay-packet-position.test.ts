import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2: RGB24 packet positions are 0, 576, 1152 for the main
// stream, independent of the smaller secondary stream's packet sizes.
for (const [position, coordinates] of [
  ["x=pos:y=2", [[0, 2], [576, 2], [1152, 2]]],
  ["x=0:y=2", [[0, 2], [0, 2], [0, 2]]],
  ["x=pos/576:y=2", [[0, 2], [1, 2], [2, 2]]],
  ["x=2:y=pos/576", [[2, 0], [2, 1], [2, 2]]]
] as const) {
  it(`overlay uses the main packet offset for ${position}`, async () => {
    const main = Buffer.from(Array.from({ length: 3 * 16 * 12 * 3 }, (_, i) => (17 * i + 11) % 256));
    const small = Buffer.from(Array.from({ length: 3 * 4 * 4 * 3 }, (_, i) => (5 * i + 1) % 256));
    const volume = Volume.fromJSON({ "/in": main, "/small": small });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "16x12", "-framerate", "4", "-i", "/in",
        "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4", "-framerate", "4", "-i", "/small",
        "-filter_complex", `[0:v][1:v]overlay=${position}:format=rgb[out]`, "-map", "[out]", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.from(main);
    for (const [frame, [x, y]] of coordinates.entries()) {
      if (x >= 16 || y >= 12) continue;
      for (let row = 0; row < 4; row++) {
        small.copy(expected, frame * 576 + ((y + row) * 16 + x) * 3, frame * 48 + row * 12, frame * 48 + (row + 1) * 12);
      }
    }
    assert.deepEqual(volume.readFileSync("/out"), expected);
    assert.deepEqual(volume.readFileSync("/in"), main);
    assert.deepEqual(volume.readFileSync("/small"), small);
  });
}

for (const [position, x] of [["pos", undefined], ["isnan(pos)*2", 2]] as const) {
  it(`overlay exposes unavailable packet offsets as NaN: x=${position}`, async () => {
    const volume = Volume.fromJSON({ "/small": Buffer.alloc(4 * 4 * 3, 255) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      args: ["-v", "error", "-f", "lavfi", "-i", "color=black:s=16x12:r=1:d=1",
        "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4", "-framerate", "1", "-i", "/small",
        "-filter_complex", `[0:v][1:v]overlay=x=${position}:y=2:format=rgb[out]`, "-map", "[out]", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    const expected = Buffer.alloc(576);
    if (x !== undefined) for (let row = 2; row < 6; row++) expected.fill(255, (row * 16 + x) * 3, (row * 16 + x + 4) * 3);
    assert.deepEqual(volume.readFileSync("/out"), expected);
  });
}
