import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-zoneplate-quadratic.json" with { type: "json" };

// Full-output FFmpeg 7.0.2 recordings isolate kx2, ky2 and kt2 against paired
// controls at 8x6, 16x12 and 24x18. Hash all four frames and all three YUV planes.
for (const recording of recordings) {
  test(`bundled zoneplate matches recorded quadratic phases: ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "lavfi", "-i", recording.source, "-frames:v", "8",
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, recording.bytes);
    assert.equal(createHash("sha256").update(output).digest("hex"), recording.sha256);
    assert.ok(checks > 1, "checks the caller budget during generation");
    assert.ok(peak >= output.length, "accounts for retained runtime and output memory");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
