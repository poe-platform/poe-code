import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/negate-rgba64le.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: both negate_alpha values preserve packed alpha.
for (const { size, expected } of fixtures) {
  for (const filter of ["null", "negate=negate_alpha=0", "negate=negate_alpha=1"]) {
    it(`preserves all rgba64le words with ${filter} at ${size}`, async () => {
      const input = Buffer.from(Array.from({ length: expected.length / 2 },
        (_, i) => (i * 37 + Math.floor(i / 13) + 11) % 256));
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba64le",
          "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "rgba64le", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(volume.readFileSync("/out"), filter === "null" ? input : Buffer.from(expected, "hex"));
    });
  }
}
