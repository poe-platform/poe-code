import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const frames = Array.from({ length: 10 }, (_, index) => Buffer.alloc(4, 20 + 17 * index));
const input = Buffer.concat(frames);

// FFmpeg 7.0.2 trim.c applies duration only when its rescaled input ticks are nonzero.
for (const [rate, clock, oneTick] of [
  ["4", "1/4", "0.25"],
  ["7/3", "3/7", "0.43"],
  ["30000/1001", "1001/30000", "0.034"],
  ["24000/1001", "1001/24000", "0.042"]
] as const) {
  for (const [filter, indices, shift] of [
    ["trim=duration=0.01", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 0],
    ["trim=duration=0", [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 0],
    [`trim=duration=${oneTick}`, [0], 0],
    ["trim=duration=0.01:start_frame=2", [2, 3, 4, 5, 6, 7, 8, 9], 0],
    ["trim=duration=0.01:start_frame=2:end_pts=5", [2, 3, 4], 0],
    ["trim=duration=0.01:start_pts=4:start_frame=2:end_pts=4:end_frame=6", [2, 3, 4, 5], 0],
    ["trim=duration=0.01:end_frame=0", [], 0],
    [`trim=duration=${oneTick}:start_frame=2:end_pts=5`, [2, 3, 4], 0],
    [`trim=duration=${oneTick}:start_frame=2:end_pts=2`, [2], 0],
    ["setpts=PTS+3,trim=duration=0.01:start_frame=2:end_pts=8", [2, 3, 4], 3],
    ["framestep=2,trim=duration=0.01:start_frame=1", [2, 4, 6, 8], 0],
    ["trim=duration=0.01:start_frame=1,framestep=2", [1, 3, 5, 7, 9], 0]
  ] as const) {
    it(`${rate} fps ${filter} preserves frame bytes and exact timestamps`, async () => {
      const volume = Volume.fromJSON({ "/in": input });
      for (const format of ["rawvideo", "framehash"]) {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          command: "ffmpeg",
          args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2",
            "-framerate", rate, "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
            "-enc_time_base", clock, "-pix_fmt", "gray", "-f", format, "/out"],
          cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        if (format === "rawvideo") {
          assert.deepEqual(volume.readFileSync("/out"), Buffer.concat(indices.map(index => frames[index]!)));
        } else {
          const lines = volume.readFileSync("/out", "utf8").toString().trim().split("\n");
          assert.ok(lines.includes(`#tb 0: ${clock}`));
          const rows = lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim()));
          assert.deepEqual(rows, indices.map(index => ["0", String(index + shift), String(index + shift), "1", "4",
            createHash("sha256").update(frames[index]!).digest("hex")]));
        }
      }
    });
  }
}
