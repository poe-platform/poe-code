import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/scale-bicubic-rgb-yuv444.json" with { type: "json" };

for (const fixture of reference.cases) {
  for (const suffix of fixture.format === "yuv444p" && fixture.size === 20
    ? ["", ":flags=bicubic", ",format=pix_fmts=yuv444p"] : [""]) {
    it(`scales RGB24 to ${fixture.size}x${fixture.size} ${fixture.format}${suffix} without clipping intermediate colors`, async () => {
      const volume = Volume.fromJSON({ "/in": Buffer.from(reference.input, "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: 8 * 1024 * 1024 } }), {
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgb24",
          "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", `scale=${fixture.size}:${fixture.size}${suffix}`,
          "-pix_fmt", fixture.format, "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      const actual = volume.readFileSync("/out") as Buffer;
      const expected = Buffer.from(fixture.expected, "hex");
      assert.equal(actual.length, expected.length);
      if (fixture.format === "yuv444p") {
        const size = fixture.size ** 2;
        for (const [plane, name] of ["Y", "U", "V"].entries()) {
          const start = plane * size;
          const mismatch = actual.subarray(start, start + size).findIndex((value, index) => value !== expected[start + index]);
          assert.equal(mismatch, -1, `${name}[${mismatch}]: ${actual[start + mismatch]} vs ${expected[start + mismatch]}`);
        }
      } else {
        assert.ok(actual.every((value, index) => Math.abs(value - expected[index]!) <= 1), "RGB24 stays within one unit of FFmpeg");
      }
    });
  }
}
