import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recordings from "./fixtures/ffmpeg-afireqsrc-bass.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: both bass preset names replace the custom bands
// while preserving the 64-tap, 8 kHz, linear-phase coefficient stream.
for (const recording of recordings) {
  test(`bundled afireqsrc bass preset: ${recording.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", stdout = 0, reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += bytes.length; } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 128);
    assert.equal(output.toString("hex"), recording.expectedHex);
    assert.equal(stdout, 0);
    assert.ok(peak > 0, "reserve runtime memory");
    assert.ok(checks > 1, "meter processing");
    assert.equal(reserved, 0);
  });
}
