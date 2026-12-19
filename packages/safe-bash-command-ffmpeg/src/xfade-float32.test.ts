import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Positive integer shifts recorded from the binary32 SLIDE/COVER/REVEAL
// arithmetic in FFmpeg n7.0.2 libavfilter/vf_xfade.c, commit
// e3a61e91030696348b56361bdf80ea358aef4a19. Keys: dimension, duration in ticks.
// This keeps the native rounding oracle out of the test implementation.
const shifts: Record<number, Record<number, number[]>> = {
  1: {
    3: [1, 0, 0],
    6: [1, 0, 0, 0, 0, 0],
    7: [1, 0, 0, 0, 0, 0, 0],
    14: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    10: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    20: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  3: {
    3: [3, 1, 0],
    6: [3, 2, 1, 1, 0, 0],
    7: [3, 2, 2, 1, 1, 0, 0],
    14: [3, 2, 2, 2, 2, 1, 1, 1, 1, 1, 0, 0, 0, 0],
    10: [3, 2, 2, 2, 1, 1, 1, 0, 0, 0],
    20: [3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0],
  },
  5: {
    3: [5, 3, 1],
    6: [5, 4, 3, 2, 1, 0],
    7: [5, 4, 3, 2, 2, 1, 0],
    14: [5, 4, 4, 3, 3, 3, 2, 2, 2, 1, 1, 1, 0, 0],
    10: [5, 4, 4, 3, 3, 2, 1, 1, 0, 0],
    20: [5, 4, 4, 4, 4, 3, 3, 3, 3, 2, 2, 2, 1, 1, 1, 1, 0, 0, 0, 0],
  },
  7: {
    3: [7, 4, 2],
    6: [7, 5, 4, 3, 2, 1],
    7: [7, 6, 5, 3, 2, 1, 0],
    14: [7, 6, 6, 5, 5, 4, 3, 3, 2, 2, 1, 1, 0, 0],
    10: [7, 6, 5, 4, 4, 3, 2, 2, 1, 0],
    20: [7, 6, 6, 5, 5, 5, 4, 4, 4, 3, 3, 3, 2, 2, 2, 1, 1, 1, 0, 0],
  },
  14: {
    3: [14, 9, 4],
    6: [14, 11, 9, 7, 4, 2],
    7: [14, 12, 10, 7, 5, 3, 1],
    14: [14, 13, 12, 11, 10, 9, 7, 7, 5, 5, 3, 3, 1, 1],
    10: [14, 12, 11, 9, 8, 7, 5, 4, 2, 1],
    20: [14, 13, 12, 11, 11, 10, 9, 9, 8, 7, 7, 6, 5, 4, 4, 3, 2, 2, 1, 0],
  },
};

for (const family of ["slide", "cover", "reveal"]) {
  for (const direction of ["left", "right", "up", "down"]) {
    const transition = family + direction;
    for (const [width, height] of [[7, 5], [5, 7], [14, 3], [3, 14], [1, 7], [7, 1]] as const) {
      for (const rate of [3, 7, 10]) {
        for (const duration of [1, 2]) {
          it(`${transition} matches native float32 pixels at ${width}x${height}, ${rate} fps, ${duration}s`, async () => {
            const count = rate * duration;
            const pixels = width * height;
            const inputs = [0, 1].map(input => Buffer.from(Array.from({ length: pixels * (count + 1) }, (_, i) => {
              const x = i % width, y = Math.floor(i / width) % height, frame = Math.floor(i / pixels);
              return input === 0 ? (x * 17 + y * 31 + frame * 7 + 13) % 256
                : (x * 43 + y * 11 + frame * 19 + 151) % 256;
            })));
            const horizontal = direction === "left" || direction === "right";
            const size = horizontal ? width : height;
            const sign = direction === "left" || direction === "up" ? -1 : 1;
            const expected = Buffer.alloc(pixels * count);
            for (let frame = 0; frame < count; frame++) {
              const shift = sign * shifts[size]![count]![frame]!;
              for (let y = 0; y < height; y++) {
                for (let x = 0; x < width; x++) {
                  const coordinate = (horizontal ? x : y) + shift;
                  const input = coordinate >= 0 && coordinate < size ? 1 : 0;
                  const wrapped = (coordinate + size) % size;
                  const moved = horizontal ? y * width + wrapped : wrapped * width + x;
                  const original = y * width + x;
                  const source = (input === 0 && family === "cover") || (input === 1 && family === "reveal") ? original : moved;
                  expected[frame * pixels + original] = inputs[input]![frame * pixels + source]!;
                }
              }
            }
            const volume = Volume.fromJSON({ "/a": inputs[0]!, "/b": inputs[1]! });
            const options = ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`, "-framerate", String(rate)];
            let stderr = "";
            const result = await executeWithVolume(createFfmpegCommand(), {
              args: ["-v", "error", ...options, "-i", "/a", ...options, "-i", "/b",
                "-filter_complex", `[0:v][1:v]xfade=transition=${transition}:duration=${duration}:offset=0[out]`,
                "-map", "[out]", "-fps_mode", "passthrough", "-frames:v", String(count), "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
              command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
              stdin: (async function* () {})(), stdout: { async write() {} },
              stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
            }, volume);
            assert.equal(result.exitCode, 0, stderr);
            // Negative slide/reveal onset reads depend on decoded packet storage;
            // their exact boundaries have separate recorded-output regressions.
            const firstFrame = sign < 0 && family !== "cover" ? pixels : 0;
            assert.deepEqual((volume.readFileSync("/out") as Buffer).subarray(firstFrame), expected.subarray(firstFrame));
          });
        }
      }
    }
  }
}
