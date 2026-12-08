import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

for (const sync of [false, true]) {
  it(`preserves a mu-law WAV format and payload (${sync ? "sync" : "async"})`, async () => {
    // Nine mu-law samples, an 18-byte WAVEFORMATEX, and an odd-sized data chunk.
    const input = Buffer.from("524946463400000057415645666d74201200000007000100401f0000401f00000100080000006661637404000000090000006461746109000000000f677fffffe78f8000", "hex");
    input.writeUInt32LE(input.length - 8, 4);
    const volume = Volume.fromJSON({});
    volume.writeFileSync("/in.wav", input);
    const args = ["-bitexact", "-v", "error", "-y", "-i", "/in.wav", "-c:a", "copy", "/out.wav"];
    if (sync) {
      const result = evalSyncFfmpeg(args, undefined,
        path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
      assert.equal(result, "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,

        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    assert.deepEqual(volume.readFileSync("/out.wav"), input);
  });
}
