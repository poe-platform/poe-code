import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/scale-child-formats.json" with { type: "json" };

// FFmpeg 7.0.2: negotiated YUV420P overrides the scaler's child formats.
for (const option of ["", "src_format=gray", "src_format=rgb24", "dst_format=gray", "dst_format=rgb24", "src_format=gray:dst_format=rgb24"]) {
  it(`scale preserves negotiated YUV420P with ${option || "default options"}`, async () => {
    const input = Buffer.from(reference.inputHex, "hex");
    const volume = Volume.fromJSON({ "/in": input });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16",
        "-framerate", "5", "-i", "/in", "-vf", `scale=12:12${option ? `:${option}` : ""}`,
        "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal((volume.readFileSync("/out") as Buffer).toString("hex"), reference.expectedHex);
    assert.deepEqual(volume.readFileSync("/in"), input);
  });
}
