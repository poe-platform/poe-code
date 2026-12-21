import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-abitscope.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 RGB24 output from signed 16-bit stereo PCM at 8000 Hz.
for (const fixture of fixtures) {
  test(`bundled ${fixture.name} matches every native byte`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.expected, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, fixture.width * fixture.height * 3 * 2);
    assert.equal(Buffer.compare(output, expected), 0, "native RGB24 bytes");
    assert.equal(Buffer.compare(Buffer.from(await readFuseFile(fs, "/in")), input), 0);
  });
}

test("bundled abitscope drains partial audio into the final video frame", async t => {
  const fixture = fixtures[2]!;
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  const args = [...fixture.args];
  args.splice(args.indexOf("-frames:v"), 2);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const frameBytes = fixture.width * fixture.height * 3;
  const output = Buffer.from(await readFuseFile(fs, "/out"));
  // At 25 fps, 4096 samples produce twelve 320-sample frames and a 256-sample tail.
  // Both chunk sizes contain whole periods of this four-sample PCM cycle.
  assert.equal(output.length, 13 * frameBytes);
  const expected = inflateSync(Buffer.from(fixture.expected, "base64")).subarray(0, frameBytes);
  for (let frame = 0; frame < 13; frame++) {
    assert.equal(Buffer.compare(output.subarray(frame * frameBytes, (frame + 1) * frameBytes), expected), 0,
      `native RGB24 bytes for frame ${frame}`);
  }
});
