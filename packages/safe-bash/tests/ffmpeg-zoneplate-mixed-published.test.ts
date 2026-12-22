import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-zoneplate-mixed.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: mixed-axis coefficients and zero-coefficient controls,
// each over four frames at 8x6, 16x12 and 24x18. Hash every output byte.
for (const recording of recordings) {
  test(`bundled zoneplate matches ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", recording.source,
        "-frames:v", "8", "-fps_mode", "passthrough", "-pix_fmt", "yuv444p",
        "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const bytes = await readFuseFile(fs, "/out");
    assert.equal(bytes.length, recording.bytes);
    assert.equal(createHash("sha256").update(bytes).digest("hex"), recording.sha256);
    assert.equal(createHash("sha256").update(bytes.subarray(0, recording.frameBytes)).digest("hex"),
      recording.firstFrameSha256);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
