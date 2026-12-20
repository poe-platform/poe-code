import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

import reference from "./stereo3d-half-width-output.json" with { type: "json" };

// Complete FFmpeg 5.1.4 recordings: four 4x4 frames at 4 fps, checked against n7.0.2.
for (const { pixelFormat, order, input, expected, checksums } of reference) {
  for (const [format, prefix, sar] of [["rawvideo", "setsar=1,", ""],
    ["framecrc", "setsar=1,", "1/2"], ["framecrc", "setsar=2/3,", "2/6"],
    ["framecrc", "", "0/2"]] as const) {
    it(`stereo3d sbsl:${order} preserves ${pixelFormat} samples and timing in ${format} with SAR ${sar}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
        maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
      } }), {
        command: "ffmpeg",
        args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
          "-s", "4x4", "-r", "4", "-i", "/in", "-vf",
          prefix + (format === "rawvideo" ? `stereo3d=in=sbsl:out=${order}` : `stereo3d=sbsl:${order}`),
          "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      if (format === "rawvideo") {
        assert.deepEqual(output, Buffer.from(expected, "hex"));
      } else {
        const lines = output.toString().trim().split("\n");
        assert.deepEqual(lines.filter(line => line.startsWith("#") && !line.startsWith("#software:")), [
          "#tb 0: 1/4", "#media_type 0: video", "#codec_id 0: rawvideo",
          "#dimensions 0: 4x4", `#sar 0: ${sar}`
        ]);
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
          checksums.map((checksum, index) => [0, index, index, 1, 48, checksum]));
      }
    });
  }
}

for (const [width, memory, filter, error] of [
  [4, 300, "null", ""],
  [4, 300, "stereo3d=sbsl:sbs2l", ""],
  [4, 300, "stereo3d=sbsl:sbs2r", "maxMemoryBytes"],
  [3, 65536, "stereo3d=sbsl:sbs2l", "input width must be even"],
  [3, 65536, "stereo3d=sbsl:sbs2r", "input width must be even"]
] as const) {
  it(`${filter} with width ${width} and memory ${memory} ${error || "succeeds"}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(width * 4 * 3), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: memory } }), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x4`,
        "-r", "4", "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, error ? 1 : 0, stderr);
    if (error) {
      assert.ok(stderr.includes(error), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    }
  });
}

it("cancels half-width eye swapping before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(4 * 4 * 3), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel half-width eye swapping");
  let frames = 0;
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    if (++frames === 2) controller.abort(reason);
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4",
      "-r", "4", "-i", "/in", "-vf", "stereo3d=sbsl:sbs2r", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
