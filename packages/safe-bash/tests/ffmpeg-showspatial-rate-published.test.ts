import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-showspatial-rate.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 RGB24 frames at 25 fps (320 samples) and 20 fps (400 samples).
// The rate and r options must select the same frames; native execution stays outside CI.
for (const fixture of fixtures) {
  test(`bundled ${fixture.name} matches native frame scheduling and pixels`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = gunzipSync(Buffer.from(fixture.input, "base64"));
    const expected = gunzipSync(Buffer.from(fixture.native, "base64"));
    await writeFuseFile(fs, "/in", input);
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
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    assert.equal(output.length, fixture.width * fixture.height * 3 * fixture.frameCount);
    assert.equal(output.length, expected.length);
    assert.equal(Buffer.compare(output, expected), 0, "native RGB24 bytes");
    assert.equal(Buffer.compare(Buffer.from(await readFuseFile(fs, "/in")), input), 0);
  });
}
