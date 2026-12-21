import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/noise-temporal.json" with { type: "json" };

// FFmpeg 7.0.2, single thread, three frames at 4 fps. Full output comparisons
// catch stale row offsets in frames two and three and changes to inactive planes.
for (const { size, filters, hex } of reference.cases) {
  for (const filter of filters) {
    it(`matches native temporal uniform ${filter} at ${size}`, async () => {
      const input = Buffer.from(reference.inputs[size as keyof typeof reference.inputs], "hex");
      const volume = Volume.fromJSON({ "/in": input });
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
          "-video_size", size, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
        command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      }, volume);
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(volume.readFileSync("/out").toString("hex"), hex);
      assert.deepEqual(volume.readFileSync("/in"), input);
    });
  }
}
