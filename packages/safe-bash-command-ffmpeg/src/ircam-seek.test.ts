import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// FFmpeg 7.1 uses power-of-two PCM packets (see mp4-ast's IRCAM packet fixtures).
// Output stream-copy seeks discard packets before -ss; input seeks start at
// the exact interleaved PCM frame.
for (const [rate, channels, outputFrames] of [[8000, 1, 512], [8000, 2, 512], [48000, 1, 4096], [48000, 2, 4096]] as const) {
  for (const inputSeek of [false, true]) {
    it(`seeks IRCAM PCM ${rate} Hz/${channels} ch at ${inputSeek ? "input" : "output"}`, async () => {
      const bytes = Buffer.alloc(17024);
      bytes.writeUInt32LE(0x0001a364); bytes.writeFloatLE(rate, 4);
      bytes.writeUInt32LE(channels, 8); bytes.writeUInt32LE(2, 12);
      for (let i = 0; i < 8000; i++) bytes.writeInt16LE(i, 1024 + i * 2);
      const volume = Volume.fromJSON({ "/input": bytes, "/output": "keep" });
      const args = ["-v", "error", "-y", ...(inputSeek ? ["-ss", "0.03"] : []), "-i", "/input",
        ...(inputSeek ? [] : ["-ss", "0.03"]), "-c:a", "copy", "-f", "s16le", "/output"];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
      const expected = bytes.subarray(1024 + (inputSeek ? rate * 0.03 : outputFrames) * channels * 2);
      assert.equal((volume.readFileSync("/output") as Buffer).equals(expected), true, "exact PCM bytes after seek");
      if (!inputSeek) {
        assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
          (path, data) => { volume.writeFileSync(path, data); return true; }), "");
        assert.equal((volume.readFileSync("/output") as Buffer).equals(expected), true, "exact PCM bytes after seek");
      }
    });
  }
}
