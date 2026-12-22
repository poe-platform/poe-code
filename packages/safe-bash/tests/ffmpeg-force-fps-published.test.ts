import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recording from "./fixtures/force-fps.json" with { type: "json" };

// FFmpeg 7.0.2 preserves all eight 16x16 YUV420P frames at 5 fps,
// with or without -force_fps. No native tools run in this test.
for (const options of [[], ["-force_fps"], ["-force_fps", "-r", "5"]]) {
  test(`bundled ffmpeg preserves rawvideo bytes for ${options.join(" ") || "the control"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(recording.inputBase64, "base64");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", checks = 0, reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv420p",
        "-video_size", "16x16", "-framerate", "5", "-i", "/in", ...options,
        "-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 8 * 384);
    assert.deepEqual(output, input);
    assert.equal(createHash("sha256").update(output).digest("hex"), recording.outputSHA256);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });
}
