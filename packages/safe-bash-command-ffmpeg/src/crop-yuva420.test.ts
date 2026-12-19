import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixtures from "./fixtures/crop-yuva420.json" with { type: "json" };
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Independent plane-address oracle for FFmpeg n7.0.2 vf_crop.c:
// Y/A use full-resolution offsets; U/V use the containing 2x2 chroma sample.
// Each fixture contains three distinct frames at 4 fps, with every byte checked.
for (const { width, height, inputHex, cases } of fixtures) {
  for (const { filter, outputWidth, outputHeight, expectedHex } of cases) {
    it(`preserves YUVA420 planes for ${width}x${height} ${filter}`, async () => {
      const input = Buffer.from(inputHex, "hex");
      const volume = Volume.fromJSON({ "/in.raw": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuva420p",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in.raw",
          "-vf", `${filter},showinfo`, "-fps_mode", "passthrough", "-pix_fmt", "yuva420p",
          "-f", "rawvideo", "/out.raw"],
        cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.ok(stderr.includes(`s:${outputWidth}x${outputHeight} `), stderr);
      assert.ok(stderr.includes("fmt:yuva420p "), stderr);
      assert.equal(volume.readFileSync("/out.raw").toString("hex"), expectedHex);
      assert.equal(volume.readFileSync("/in.raw").toString("hex"), inputHex);
    });
  }
}
