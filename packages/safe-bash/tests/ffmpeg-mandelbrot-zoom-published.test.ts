import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-mandelbrot-zoom.json" with { type: "json" };

// FFmpeg 7.0.2 RGB24 recordings at 8x6, 16x12 and 24x18. The three
// option pairs share one baseline per size; retain each distinct render once.
for (const recording of recordings) {
  test(`bundled mandelbrot matches recorded zoom: ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "lavfi", "-i", recording.source, "-t", "1",
        "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, recording.frameBytes * recording.frames.length);
    for (const [frame, expected] of recording.frames.entries()) {
      const bytes = output.subarray(frame * recording.frameBytes, (frame + 1) * recording.frameBytes);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), expected, `frame ${frame}`);
    }
  });
}
