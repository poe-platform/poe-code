import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/scale-dst-range.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 pixels, including excursions outside limited range.
for (const [options, range, colorRange] of [
  ["dst_range=0", 0], ["dst_range=1", 1],
  ["dst_range=1:out_range=limited", 0], ["dst_range=0:out_range=full", 1],
  ["dst_range=1:out_range=auto", 1], ["dst_range=0:out_range=2", 1],
  ["dst_range=1", 0, "limited"], ["dst_range=0", 1, "full"]
] as const) {
  it(`scale honors ${options} with output range ${colorRange ?? "unspecified"}`, async () => {
    const input = Buffer.from(reference.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-framerate", "5", "-i", "/in", "-vf", `scale=12:12:${options}`,
        ...(colorRange ? ["-color_range:v:0", colorRange] : []),
        "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), reference.expectedHex[range]);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}

for (const option of ["dst_range=-1", "dst_range=2", "dst_range=NaN", "out_range=3"]) {
  it(`rejects ${option} without replacing the output`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(reference.inputHex, "hex"), "/out": "keep" });
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-i", "/in", "-vf", `scale=12:12:${option}`, "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    }, volume);
    assert.notEqual(result.exitCode, 0);
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  });
}
