import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/ssim360-sync.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: four main frames at 4 fps, four reference frames at 3 fps.
for (const fixture of fixtures) {
  for (const mode of fixture.mode === "default" ? ["default", "0", ""] : ["nearest", "1"]) {
    it(`matches SSIM360 mixed-rate statistics and main packets at ${fixture.width}x${fixture.height}, ${mode || "implicit default"}`, async () => {
      const { width, height } = fixture, size = width * height;
      const inputs = [false, true].map(reference => Buffer.from(Array.from({ length: size * 3 * 4 }, (_, i) => {
        const x = i % width, y = Math.floor(i / width) % height;
        const plane = Math.floor(i / size) % 3, frame = Math.floor(i / (size * 3));
        const delta = reference && (x + y + plane + frame) % 4 ?
          (y >= height / 2 ? 36 + 7 * plane : 9 + 3 * plane + 9 * frame) : 0;
        return 16 + (13 * x + 29 * y + 23 * plane + 11 * frame + delta) % 215;
      })));
      for (const [index, hash] of [fixture.inputSha256, fixture.referenceSha256].entries()) {
        assert.equal(createHash("sha256").update(inputs[index]!).digest("hex"), hash);
      }
      const volume = Volume.fromJSON({ "/in": inputs[0]!, "/in2": inputs[1]! });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        args: ["-v", "error", ...["/in", "/in2"].flatMap((path, index) => ["-f", "rawvideo",
          "-pixel_format", "yuv444p", "-video_size", `${width}x${height}`, "-framerate", index ? "3" : "4", "-i", path]),
        "-filter_complex", `[0:v][1:v]ssim360=stats_file=stats:use_tape=1${mode ? `:ts_sync_mode=${mode}` : ""}[out]`,
        "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "framecrc", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), fixture.framecrc);
      assert.equal(volume.readFileSync("/stats", "utf8"), fixture.stats);
    });
  }
}
