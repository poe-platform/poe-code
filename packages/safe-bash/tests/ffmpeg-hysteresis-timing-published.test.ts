import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-hysteresis-timing.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: a 10 fps primary and longer 3 fps secondary.
// shortest=1:repeatlast=0 leaves only primary timestamps driving output.
for (const fixture of fixtures) {
  test(`bundled hysteresis selects ${fixture.mode} secondary timestamps`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, input] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, inflateSync(Buffer.from(input, "base64")));
    }
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 10 * 16 * 16);
    assert.deepEqual(output, inflateSync(Buffer.from(fixture.expected, "base64")));
    for (const [path, input] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), inflateSync(Buffer.from(input, "base64")));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
