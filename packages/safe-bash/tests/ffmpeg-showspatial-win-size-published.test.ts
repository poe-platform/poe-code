import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-showspatial-win-size.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 RGB24 frames from identical stereo PCM at 64×48 and 25 fps.
// Compare all three frames to cover both the transform length and hop accounting.
for (const sample of fixture.cases) {
  test(`bundled showspatial win_size=${sample.windowSize} matches native frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = gunzipSync(Buffer.from(fixture.input, "base64"));
    const expected = gunzipSync(Buffer.from(sample.native, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    let peak = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: sample.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 3 * 64 * 48 * 3);
    assert.equal(output.length, expected.length);
    assert.equal(Buffer.compare(output, expected), 0, "native RGB24 bytes");
    assert.equal(Buffer.compare(Buffer.from(await readFuseFile(fs, "/in")), input), 0);
    assert.ok(checks >= 3);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
  });
}
