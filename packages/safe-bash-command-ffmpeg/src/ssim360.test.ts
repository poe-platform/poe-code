import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings: identical gray equirectangular textures
// (13*x+29*y+37*t)%256 at 4 fps. Only linear Y/All scores are qualified; dB is excluded.
for (const [width, height, count, hash] of [
  [64, 32, 4, "0ff4c88006176c63fee3ef241f49e7fa74dfd4bbaa7a0b61087df84773bec8b5"],
  [128, 64, 4, "23ec559a060d6f0f13635799d9e1805164891f0cd77ac500edda928a032216c2"],
  [128, 64, 12, "e4dd5bae308b2fecfc0b4007e8313431730972185a058b28281bb83f874f5f93"]
] as const) {
  for (const filter of ["ssim360", "null"]) {
    it(`${filter} matches recorded ${width}x${height}/${count} frames and scores`, async () => {
      const input = Buffer.from(Array.from({ length: width * height * count }, (_, i) =>
        (13 * (i % width) + 29 * (Math.floor(i / width) % height) + 37 * Math.floor(i / (width * height))) % 256));
      const volume = Volume.fromJSON({ "/in": input, "/in2": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", ...["/in", "/in2"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", path]),
        "-filter_complex", `${filter === "ssim360" ? "[0:v][1:v]" : "[0:v]"}${filter},showinfo[out]`,
        "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const bytes = volume.readFileSync("/out") as Buffer;
      assert.deepEqual(bytes, input);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), hash);
      const scores = stderr.split("\n").filter(line => line.includes("SSIM360 Y:"));
      assert.equal(scores.length, filter === "null" ? 0 : 1);
      if (filter !== "null") {
        assert.ok(scores[0]!.includes("Y:1.000000"), stderr);
        assert.ok(scores[0]!.includes("All:1.000000"), stderr);
      }
      const frames = stderr.split("\n").filter(line => line.includes("pts_time:"));
      assert.equal(frames.length, count, stderr);
      for (const [index, line] of frames.entries()) {
        assert.equal(Number(line.split("pts_time:")[1]!.trim().split(" ")[0]), index / 4);
      }
    });
  }
}

for (const [graph, level, change, error] of [
  ["[1:v:0][0:v:0]ssim360@quality,negate[out]", "error", "", ""],
  ["[0:v]ssim360[out]", "info", "", "two video inputs"],
  ["[0:v][2:v]ssim360[out]", "info", "", "unavailable"],
  ["[0:v][1:v]ssim360[wrong]", "info", "", "mapped exactly once"],
  ["[0:v][1:v]ssim360=unknown=1[out]", "info", "", "options are not supported"],
  ["[0:v][1:v]ssim360[out]", "info", "different", "only identical"],
  ["[0:v][1:v]ssim360[out]", "info", "constant", "only nonconstant"],
  ["[0:v][1:v]ssim360[out]", "info", "short", "matching frame counts"]
] as const) {
  it(`validates ${graph} with ${change || level} inputs before writing output`, async () => {
    const input = Buffer.from(Array.from({ length: 64 * 32 * 2 }, (_, i) => i % 256));
    if (change === "constant") input.fill(37);
    const reference = Buffer.from(input);
    if (change === "different") reference[reference.length - 1] = 0;
    const volume = Volume.fromJSON({ "/in": input, "/in2": change === "short" ? reference.subarray(0, 2048) : reference, "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: ["-v", level, "-y", ...["/in", "/in2"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "gray",
        "-video_size", "64x32", "-framerate", "4", "-i", path]),
      "-filter_complex", graph, "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
    }, volume);
    assert.ok(!stderr.includes("SSIM360 Y:"), stderr);
    if (error) {
      assert.notEqual(result.exitCode, 0);
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out").toString(), "KEEP");
    } else {
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), input.map(value => 255 - value));
    }
  });
}
