import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createFfmpegCommand } from "../../src/commands/ffmpeg/index.js";

for (const frames of [257, 1025]) {
  it(`the bundled FFmpeg encodes and copies ${frames} stereo PCM frames directly to WavPack`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(frames * 4);
    for (let i = 0; i < frames; i++) for (let channel = 0; channel < 2; channel++) {
      input.writeInt16LE(Math.round(6000 * Math.sin(i * 0.13 + channel * 0.7)), i * 4 + channel * 2);
    }
    await writeFuseFile(fs, "/in", input);
    const command = createFfmpegCommand();
    for (const args of [
      ["-f", "s16le", "-ar", "8000", "-ac", "2", "-i", "/in", "-c:a", "wavpack", "-f", "wv", "/out.wv"],
      ["-i", "/out.wv", "-c:a", "copy", "/copy.wv"],
      ["-i", "/out.wv", "-c:a", "pcm_s16le", "-f", "s16le", "/decoded.raw"],
      ["-i", "/copy.wv", "-c:a", "pcm_s16le", "-f", "s16le", "/copy.raw"]
    ]) {
      let stderr = "";
      const result = await command.execute({ command: "ffmpeg", args: ["-v", "error", "-y", ...args],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
    }
    const encoded = Buffer.from(await readFuseFile(fs, "/out.wv"));
    assert.equal(encoded.toString("ascii", 0, 4), "wvpk");
    // Partial final blocks must not add PCM padding or change the total frame count.
    assert.equal(encoded.readUInt32LE(12), frames);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copy.wv")), encoded);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/decoded.raw")), input);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/copy.raw")), input);
  });
}
