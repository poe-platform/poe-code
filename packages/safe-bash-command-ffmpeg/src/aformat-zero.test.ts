import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg n7.0.2 libswresample/audioconvert.c: integer zero converts to +0;
// floating conversions preserve signed zero. Default conversion has no dither.
for (const [format, scale] of [
  ["u8", 128], ["u8p", 128],
  ["s16", 32768], ["s16p", 32768],
  ["s32", 2 ** 31], ["s32p", 2 ** 31],
  ["s64", 2 ** 63], ["s64p", 2 ** 63],
  ["flt", 0], ["fltp", 0], ["dbl", 0], ["dblp", 0]
] as const) {
  for (const outputFormat of ["f32le", "f64le"] as const) {
    it(`aformat ${format} exports correct zero signs as ${outputFormat}`, async () => {
      const quarterLsb = 0.25 / (scale || 32768);
      const samples = [-quarterLsb, quarterLsb, -0, 0, -0.25, 0.25];
      const input = Buffer.alloc(samples.length * 8);
      samples.forEach((value, i) => input.writeDoubleLE(value, i * 8));
      const expectedSamples = scale ? [0, 0, 0, 0, -0.25, 0.25] : samples;
      const width = outputFormat === "f32le" ? 4 : 8;
      const expected = Buffer.alloc(expectedSamples.length * width);
      expectedSamples.forEach((value, i) => {
        if (width === 4) expected.writeFloatLE(value, i * width);
        else expected.writeDoubleLE(value, i * width);
      });
      const volume = Volume.fromJSON({ "/in.raw": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        command: "ffmpeg",
        args: ["-y", "-f", "f64le", "-ar", "8000", "-ac", "1", "-i", "/in.raw",
          "-af", `aformat=sample_fmts=${format}`, "-c:a", `pcm_${outputFormat}`,
          "-f", outputFormat, "/out.raw"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(volume.readFileSync("/out.raw"), expected);
    });
  }
}
