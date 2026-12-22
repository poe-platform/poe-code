import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-zoneplate-linear.json" with { type: "json" };

// FFmpeg 7.0.2 recordings isolate k0, kx, ky and kt against paired controls
// at 8x6, 16x12 and 24x18. Hash all four frames and all three YUV planes.
for (const recording of recordings) {
  test(`bundled zoneplate matches recorded constant/linear phases: ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "lavfi", "-i", recording.source, "-frames:v", "8",
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, recording.bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), recording.sha256);
  });
}
