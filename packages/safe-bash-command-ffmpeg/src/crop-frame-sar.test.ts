import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 crop changes the link SAR but forwards the original frame SAR.
// pad eval=init uses that link; eval=frame reconfigures from frame properties.
for (const format of ["gray", "rgb24", "rgba"] as const) {
  const channels = format === "gray" ? 1 : format === "rgb24" ? 3 : 4;
  const input = Buffer.from(Array.from({ length: 3 * 8 * 6 * channels }, (_, offset) => {
    const frame = Math.floor(offset / (8 * 6 * channels));
    const pixel = Math.floor(offset / channels) % (8 * 6);
    if (format === "gray") return frame === 1 ? 255 : 0;
    return (pixel * [13, 5, 19, 11][offset % channels]! + frame * [31, 7, 11, 17][offset % channels]!) % 256;
  }));
  for (const sar of ["2/1", "1/2"]) {
    for (const keepAspect of [0, 1]) {
      for (const evaluation of [undefined, "init", "frame"]) {
        it(`${format} crop keeps frame SAR ${sar}, keep_aspect=${keepAspect}, pad=${evaluation ?? "none"}`, async () => {
          // Recorded reference dimensions for 8x6 -> 4x4 with centered square-DAR padding.
          const [width, height] = evaluation === undefined ? [4, 4] : sar === "2/1"
            ? [4, keepAspect && evaluation === "init" ? 11 : 8]
            : [keepAspect && evaluation === "init" ? 6 : 8, 4];
          const expected = Buffer.alloc(3 * width! * height! * channels);
          if (channels === 4) for (let i = 3; i < expected.length; i += 4) expected[i] = 255;
          const left = Math.trunc((width! - 4) / 2);
          const top = Math.trunc((height! - 4) / 2);
          for (let frame = 0; frame < 3; frame++) {
            for (let row = 0; row < 4; row++) {
              const start = (frame * 48 + (row + 1) * 8 + 2) * channels;
              expected.set(input.subarray(start, start + 4 * channels),
                (frame * width! * height! + (row + top) * width! + left) * channels);
            }
          }
          const volume = Volume.fromJSON({ "/in": input });
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand(), {
            args: ["-v", "info", "-f", "rawvideo", "-pixel_format", format, "-video_size", "8x6",
              "-framerate", "2", "-i", "/in", "-vf",
              `setsar=${sar},crop=4:4:2:1:keep_aspect=${keepAspect}` +
                (evaluation ? `,pad=iw:ih:(ow-iw)/2:(oh-ih)/2:black:eval=${evaluation}:aspect=1` : "") + ",showinfo",
              "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", "/out"],
            cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          } as never, volume);
          assert.equal(result.exitCode, 0, stderr);
          const frames = stderr.split("\n").filter(line => line.startsWith("[showinfo] n:"));
          assert.equal(frames.length, 3, stderr);
          for (const frame of frames) {
            assert.ok(frame.includes(` sar:${sar} s:${width}x${height} `), frame);
          }
          assert.deepEqual(volume.readFileSync("/out"), expected);
        });
      }
    }
  }
}

for (const [filter, sar, width, height] of [
  ["setsar=3/2", "3/2", 4, 4],
  ["setdar=3/2", "3/2", 4, 4],
  ["transpose=1", "1/2", 4, 4],
  ["scale=8:4", "1/1", 8, 4]
] as const) {
  it(`updates retained crop frame SAR through ${filter}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(8 * 6, 255) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "8x6",
        "-i", "/in", "-vf", `setsar=2,crop=4:4:2:1:keep_aspect=1,${filter},showinfo`,
        "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(stderr.includes(` sar:${sar} s:${width}x${height} `), stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.alloc(width * height, 255));
  });
}
