import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/interlace-yuv444.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: all three planes of three consecutive frames.
for (const { size, inputBase64, outputs } of cases) {
  for (const { filter, expectedBase64 } of outputs) {
    it(`matches every YUV444P byte for ${size}/${filter}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(inputBase64, "base64") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(expectedBase64, "base64"));
    });
  }
}
