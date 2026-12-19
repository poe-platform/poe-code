import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";
import { fixture, run } from "./helpers.js";

const frames = (values: readonly number[]) => Buffer.from(values.flatMap(value => [value, value, value, value]));
const input = frames([20, 40, 60, 80, 100, 120]);

// FFmpeg f_loop.c rescales time from microseconds to input ticks with
// AV_ROUND_NEAR_INF, then starts buffering on either the frame count or PTS.
// FFmpeg 8 setpts clears durations but retains the rate used for loop offsets.
for (const [rate, prefix, options, pictures, timestamps, duration] of [
  ["4", "", "1:1:-1:0.1", [20, 20, 40, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1],
  ["4", "", "1:1:-1:0.124999", [20, 20, 40, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1],
  ["4", "", "1:1:-1:0.125", [20, 40, 40, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1],
  ["4", "", "1:1:-1:0.125001", [20, 40, 40, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1],
  ["7/3", "", "1:1:-1:0.214285", [20, 20, 40, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1],
  ["7/3", "", "1:1:-1:0.214286", [20, 40, 40, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1],
  ["30000/1001", "", "1:1:-1:0.050049", [20, 40, 40, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1],
  ["30000/1001", "", "1:1:-1:0.05005", [20, 40, 60, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1],
  ["30000/1001", "", "1:1:-1:0.050051", [20, 40, 60, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1],
  ["4", "setpts=PTS+1,", "1:1:-1:0.374999", [20, 20, 40, 60, 80, 100, 120], [1, 2, 3, 4, 5, 6, 7], 0],
  ["4", "setpts=PTS+1,", "1:1:-1:0.375", [20, 40, 40, 60, 80, 100, 120], [1, 2, 3, 4, 5, 6, 7], 0],
  ["4", "settb=1/8,", "1:1:-1:0.0625", [20, 40, 40, 60, 80, 100, 120], [0, 2, 4, 6, 8, 10, 12], 2],
  ["4", "", "1:9:-1:0.1", [20, 40, 60, 80, 100, 120, 20, 40, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 1],
  ["4", "", "1:1:5:0.1", [20, 20, 40, 60, 80, 100, 120], [0, 1, 2, 3, 4, 5, 6], 1]
] as const) {
  test(`bundled ffmpeg rounds loop time in input ticks: ${rate} fps, ${prefix}loop=${options}`, async t => {
    const fs = await fixture({ "in.gray": input });
    t.after(() => fs.destroy());
    const result = await run("ffmpeg", ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
      "-video_size", "2x2", "-framerate", rate, "-i", "in.gray", "-vf", `${prefix}loop=${options},showinfo`,
      "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "pipe:1"],
    { fs, commands: [createFfmpegCommand()] });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, frames(pictures));
    const rows = [...result.stderr.matchAll(/\bn:\s*(\d+)\s+pts:\s*(-?\d+)\s+pts_time:\S+\s+duration:\s*(\d+)/g)];
    assert.deepEqual(rows.map(row => [Number(row[1]), Number(row[2]), Number(row[3])]),
      timestamps.map((pts, index) => [index, pts, duration]), result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/work/in.gray")), input);
  });
}
