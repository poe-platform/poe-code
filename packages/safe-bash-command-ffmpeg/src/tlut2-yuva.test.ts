import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/tlut2-yuva.json" with { type: "json" };

// Byte-for-byte recordings from FFmpeg 7.0.2, including all four YUVA planes.
for (const fixture of fixtures) {
  for (const { filter, output } of [
    { filter: "[0:v]null[v]", output: fixture.input }, ...fixture.cases
  ]) {
    it(`tlut2 preserves independent YUVA planes: ${filter} ${fixture.size}`, async () => {
      const volume = Volume.fromJSON({ "/0": Buffer.from(fixture.input, "hex") });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", fixture.size, "-framerate", "4", "-i", "/0",
          "-filter_complex", filter, "-map", "[v]", "-fps_mode", "passthrough",
          "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(output, "hex"));
    });
  }
}
