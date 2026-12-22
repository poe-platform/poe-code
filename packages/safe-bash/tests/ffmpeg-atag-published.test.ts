import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 behavior: PCM16 WAV accepts tag 1; float tag 3
// fails with status 183 and an empty output. Keep PCM assertions independent
// of the muxer's version metadata.
for (const [tag, exitCode] of [["0x1", 0], ["0x3", 183]] as const) {
  test(`bundled ffmpeg validates -atag ${tag} for PCM16 WAV`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from([0, 0, 1, 0, 255, 127, 0, 128]);
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-y", "-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in",
        "-atag", tag, "-f", "wav", "/out"],
      fs, cwd: "/", env: { FFMPEG_DATADIR: "/" },
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, exitCode, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    if (exitCode !== 0) {
      assert.equal(output.length, 0);
      assert.match(stderr, /Tag .* incompatible with output codec/);
      return;
    }
    assert.equal(stderr, "");
    assert.equal(output.toString("ascii", 0, 4), "RIFF");
    assert.equal(output.toString("ascii", 8, 12), "WAVE");
    const fmt = output.indexOf("fmt ");
    assert.ok(fmt >= 12);
    assert.equal(output.readUInt16LE(fmt + 8), 1);
    assert.equal(output.readUInt16LE(fmt + 10), 2);
    assert.equal(output.readUInt32LE(fmt + 12), 8000);
    assert.equal(output.readUInt16LE(fmt + 22), 16);
    const data = output.indexOf("data");
    assert.ok(data > fmt);
    assert.equal(output.readUInt32LE(data + 4), input.length);
    assert.deepEqual(output.subarray(data + 8), input);
  });
}
