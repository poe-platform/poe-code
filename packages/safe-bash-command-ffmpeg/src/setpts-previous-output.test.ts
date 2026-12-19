import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Recorded FFmpeg framecrc packets: stream, DTS, PTS, duration, size, checksum.
const checksums = ["0x0014000a", "0x0136007e", "0x025800f2", "0x037a0166"];
for (const previous of ["PREV_OUTPTS", "PREV_OUTT/TB"]) {
  for (const [prefix, step, suffix, timestamps, duration, firstFrame] of [
    ["", 1.9, "", [0, 1, 2, 3], 5, 0],
    ["", 2, "", [0, 2, 4, 6], 5, 0],
    ["trim=start_frame=1:end_frame=4,", 1.9, "", [0, 1, 2], 4, 1],
    ["", 1.9, ",fps=20", [0, 1, 2, 3], 1, 0]
  ] as const) {
    it(`setpts stores emitted timestamps for ${previous} + ${step} after ${prefix || "input"}${suffix}`, async () => {
      const input = Buffer.from(`010203041e1f20213b3c3d3e58595a5b${prefix ? "75767778" : ""}`, "hex");
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2",
          "-framerate", prefix ? "5" : "4", "-i", "/in", "-vf",
          `${prefix}settb=1/20,setpts='if(isnan(${previous}),0,${previous}+${step})'${suffix}`,
          "-fps_mode", "passthrough", "-enc_time_base", "1/20", "-pix_fmt", "gray", "-f", "framecrc", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const lines = volume.readFileSync("/out", "utf8").toString().trim().split("\n");
      assert.ok(lines.includes("#tb 0: 1/20"));
      assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim())),
        timestamps.map((pts, index) => ["0", String(pts), String(pts), String(duration), "4", checksums[firstFrame + index]]));
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}

for (const previous of ["PREV_INPTS", "PREV_INT/TB"]) {
  it(`setpts keeps ${previous} independent of emitted timestamps`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from("010203041e1f20213b3c3d3e58595a5b", "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2",
        "-framerate", "4", "-i", "/in", "-vf", `settb=1/20,setpts='if(isnan(${previous}),0,${previous}+1.9)'`,
        "-fps_mode", "passthrough", "-enc_time_base", "1/20", "-pix_fmt", "gray", "-f", "framecrc", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const lines = volume.readFileSync("/out", "utf8").toString().trim().split("\n");
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(field => field.trim())),
      [0, 1, 6, 11].map((pts, index) => ["0", String(pts), String(pts), "5", "4", checksums[index]]));
  });
}
