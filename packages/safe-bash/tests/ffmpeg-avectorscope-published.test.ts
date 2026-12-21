import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-avectorscope.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 RGB24 bytes; reference execution stays outside CI.
for (const fixture of fixtures) for (const drain of [false, true]) {
  test(`bundled ${fixture.name} matches native pixels and frame count (drain=${drain})`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = gunzipSync(Buffer.from(fixture.input, "base64"));
    const expected = gunzipSync(Buffer.from(fixture.native, "base64"));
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
    // At 25 fps and 8000 Hz, each frame consumes 320 stereo sample pairs.
    // EOF emits the final partial block; this repeating input saturates the same pixels.
    const frames = drain ? Math.ceil(input.length / 4 / 320) : 2;
    const frame = expected.subarray(0, expected.length / 2);
    assert.equal(output.length, frame.length * frames);
    assert.equal(Buffer.compare(output.subarray(0, expected.length), expected), 0, "recorded native RGB24 bytes");
    for (let offset = expected.length; offset < output.length; offset += frame.length) {
      assert.equal(Buffer.compare(output.subarray(offset, offset + frame.length), frame), 0,
        `drained RGB24 frame ${offset / frame.length}`);
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    assert.equal(Buffer.compare(Buffer.from(await readFuseFile(fs, "/in")), input), 0);
  });
}
