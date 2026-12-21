import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/negate-ya8.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: YA8 negotiates ARGB for the default negate mask.
for (const { size, input, negated } of fixtures) {
  for (const filter of ["negate=negate_alpha=1", "negate=negate_alpha=0", "null"]) {
    it(`matches every raw YA8 byte for ${filter} at ${size}`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
      const errors: Uint8Array[] = [];
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "ya8", "-video_size", size,
          "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough",
          "-pix_fmt", "ya8", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(filter === "null" ? input : negated, "hex"));
    });
  }
}
