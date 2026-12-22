import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/fftdnoiz-window.json" with { type: "json" };

// FFmpeg 7.0.2 recordings. The 32x32 Bartlett result differs at five bytes
// between scalar and default CPU paths; accept either complete recording.
for (const fixture of cases) {
  for (const profile of [...fixture.profiles,
    ...(fixture.width === 32 ? [{ ...fixture.profiles[1]!, filter: "fftdnoiz=block=8:sigma=40:window=bartlett" }] : []),
    { filter: "null", outputs: [fixture.input] }]) {
    it(`matches YUV444P ${fixture.width}x${fixture.width} ${profile.filter}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.input, "base64") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", `${fixture.width}x${fixture.width}`, "-framerate", "4", "-i", "/in",
          "-vf", profile.filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-f", "rawvideo", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const output = volume.readFileSync("/out") as Buffer;
      assert.ok(profile.outputs.some(expected => output.equals(Buffer.from(expected, "base64"))),
        "complete output must match a recorded CPU path");
    });
  }
}
