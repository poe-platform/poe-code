import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/ssim360-tape.json" with { type: "json" };

// FFmpeg 7.0.2 recordings. Verify the compact texture recipe against the original bytes.
for (const fixture of fixtures) {
  for (const option of ["f", "stats_file", ""]) {
    it(`ssim360 tape ${fixture.width}x${fixture.height} ${option || "without report"}`, async () => {
      const { width, height } = fixture;
      const size = width * height;
      const inputs = [false, true].map(reference => Buffer.from(Array.from({ length: size * 3 }, (_, i) => {
        const x = i % width, y = Math.floor(i / width) % height, plane = Math.floor(i / size);
        return 16 + (13 * x + 29 * y + 23 * plane +
          (reference && (x + y + plane) % 4 ? (y >= height / 2 ? 36 + 7 * plane : 9 + 3 * plane) : 0)) % 215;
      })));
      for (const [index, hash] of [fixture.inputSha256, fixture.referenceSha256].entries()) {
        assert.equal(createHash("sha256").update(inputs[index]!).digest("hex"), hash);
      }
      // Repeating the recorded frame also verifies per-frame numbering and reporting.
      const volume = Volume.fromJSON({ "/in": Buffer.concat([inputs[0]!, inputs[0]!]),
        "/in2": Buffer.concat([inputs[1]!, inputs[1]!]) });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", ...["/in", "/in2"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", path]),
        "-filter_complex", `[0:v][1:v]ssim360=use_tape=1${option ? `:${option}=stats` : ""}[out]`,
        "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "framecrc", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const packet = fixture.framecrc.trimEnd().split("\n").at(-1)!;
      assert.equal(volume.readFileSync("/out").toString(), fixture.framecrc +
        packet.replace("0,          0,          0,", "0,          1,          1,") + "\n");
      if (option) assert.equal(volume.readFileSync("/stats").toString(), fixture.stats + fixture.stats.replace("n:1", "n:2"));
      else assert.equal(volume.existsSync("/stats"), false);
    });
  }
}
