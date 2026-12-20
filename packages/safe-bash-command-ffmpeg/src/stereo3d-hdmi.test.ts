import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Checksums recorded with FFmpeg 5.1.4; sample values distinguish eyes, rows and planes.
for (const [pixelFormat, eyeHeight, checksum] of [
  ["rgb24", 720, 0xf8fcac86], ["rgb24", 1080, 0x043d7949],
  ["gbrp", 720, 0xd06bac86], ["gbrp", 1080, 0xe2cb7949]
] as const) {
  for (const format of ["rawvideo", "framecrc"]) {
    it(`stereo3d HDMI preserves ${pixelFormat} ${eyeHeight}-line eyes, blank rows and timing in ${format}`, async () => {
      const height = eyeHeight * 2 + eyeHeight / 24;
      const input = Buffer.alloc(128 * eyeHeight * 3);
      const expected = Buffer.alloc(64 * height * 3);
      for (let eye = 0; eye < 2; eye++) {
        for (let y = 0; y < eyeHeight; y++) {
          for (let x = 0; x < 64; x++) {
            for (let channel = 0; channel < 3; channel++) {
              const value = (eye === 0 ? 19 + 3 * y + 7 * x + 31 * channel :
                137 + 5 * y + 11 * x + 17 * channel) % 256;
              const plane = (channel + 2) % 3;
              const outputY = y + eye * (eyeHeight + eyeHeight / 24);
              input[pixelFormat === "rgb24" ? (y * 128 + eye * 64 + x) * 3 + channel :
                plane * 128 * eyeHeight + y * 128 + eye * 64 + x] = value;
              expected[pixelFormat === "rgb24" ? (outputY * 64 + x) * 3 + channel :
                plane * 64 * height + outputY * 64 + x] = value;
            }
          }
        }
      }
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: {
        maxCpuMs: 1000, maxMemoryBytes: 8388608, maxFrames: 16, maxPixelsPerFrame: 150000,
        maxInputBytes: 524288, maxOutputBytes: 524288, maxDurationSeconds: 2
      } }), {
        command: "ffmpeg",
        args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
          "-s", `128x${eyeHeight}`, "-r", "2", "-i", "/in", "-vf",
          format === "rawvideo" ? "stereo3d=in=sbsl:out=hdmi" : "stereo3d=sbsl:hdmi",
          "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      if (format === "rawvideo") {
        assert.deepEqual(output, expected);
      } else {
        const lines = output.toString().trim().split("\n");
        assert.ok(lines.includes(`#dimensions 0: 64x${height}`), output.toString());
        assert.ok(lines.includes("#tb 0: 1/2"), output.toString());
        assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
          [[0, 0, 0, 1, expected.length, checksum]]);
      }
    });
  }
}

for (const [width, height, filter, limits, error] of [
  [128, 720, "null", { maxMemoryBytes: 950000 }, ""],
  [128, 720, "stereo3d=sbsl:hdmi", { maxMemoryBytes: 950000 }, "maxMemoryBytes"],
  [128, 720, "null", { maxPixelsPerFrame: 93000 }, ""],
  [128, 720, "stereo3d=sbsl:hdmi", { maxPixelsPerFrame: 93000 }, "maxPixelsPerFrame"],
  [128, 719, "stereo3d=sbsl:hdmi", {}, "720 or 1080"],
  [128, 1081, "stereo3d=sbsl:hdmi", {}, "720 or 1080"],
  [127, 720, "stereo3d=sbsl:hdmi", {}, "input width must be even"]
] as const) {
  it(`${filter} at ${width}x${height} with ${JSON.stringify(limits)} ${error || "succeeds"}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(width * height * 3), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${width}x${height}`,
        "-r", "2", "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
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

it("cancels HDMI packing before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(128 * 720 * 3), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel HDMI packing");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    if (width === 64 && height === 1470) controller.abort(reason);
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "128x720",
      "-r", "2", "-i", "/in", "-vf", "stereo3d=sbsl:hdmi", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
