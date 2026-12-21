import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-showspectrum.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 RGB24 bytes, including the eleven/eight/sixteen-frame streams through EOF.
// Native reference execution stays outside CI.
for (const fixture of fixtures) for (const drain of [false, true]) {
  test(`bundled ${fixture.name} matches native pixels and frame count (drain=${drain})`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = gunzipSync(Buffer.from(fixture.input, "base64"));
    const expected = gunzipSync(Buffer.from(drain ? fixture.drained : fixture.native, "base64"));
    await writeFuseFile(fs, "/in", input);
    const args = [...fixture.args];
    if (drain) args.splice(args.indexOf("-frames:v"), 2);
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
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
    assert.equal(output.length, expected.length);
    assert.equal(Buffer.compare(output, expected), 0, "native RGB24 bytes");
    assert.equal(Buffer.compare(Buffer.from(await readFuseFile(fs, "/in")), input), 0);
  });
}
