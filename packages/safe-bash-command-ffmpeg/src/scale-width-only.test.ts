import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg treats width without height as a complete image size.
const validScales = ["8x6", "w=8x6", "width=8x6", "s=8x6", "size=8x6",
  "8:6", "w=8:h=6", "width=8:height=6", "w=8:h=ih"];
for (const scale of ["8", "w=8", "width=8", "w=8:flags=neighbor", ...validScales]) {
  it(`scale=${scale} requires a complete size or paired dimensions`, async () => {
    const input = Buffer.from(Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216));
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "8x6",
        "-i", "/in", "-vf", `scale=${scale}`, "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (validScales.includes(scale)) {
      assert.equal(result.exitCode, 0, stderr);
      assert.equal((volume.readFileSync("/out") as Buffer).length, input.length);
    } else {
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes("scale: invalid size"), stderr);
      assert.equal(volume.existsSync("/out"), false);
    }
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
