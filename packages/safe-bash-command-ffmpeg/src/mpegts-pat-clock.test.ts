import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/mpegts-pid.m4a", import.meta.url));
const args = ["-y", "-v", "error", "-i", "/in", "-c", "copy", "-muxrate", "250000", "-pat_period", "0.05", "-f", "mpegts", "/out"];

// The serializer tests cover the period matrix and unchanged AAC payload.
for (const sync of [false, true]) {
  it(`repeats PAT/PMT during AAC padding (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined,
        path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
    } else {
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, 0, stderr);
    }
    const bytes = volume.readFileSync("/out") as Buffer;
    const positions = new Map([[0, [] as number[]], [4096, [] as number[]]]);
    for (let offset = 0; offset < bytes.length; offset += 188) {
      assert.equal(bytes[offset], 0x47);
      positions.get(bytes.readUInt16BE(offset + 1) & 8191)?.push(offset / 188);
    }
    // Recorded FFmpeg 7.0.2 packet positions at 50 ms.
    assert.deepEqual(positions.get(0), [1, 9, 18, 27, 36, 45, 54, 63, 72, 81, 90, 99, 108]);
    assert.deepEqual(positions.get(4096), [2, 10, 19, 28, 37, 46, 55, 64, 73, 82, 91, 100, 109]);
  });
}

it("rejects repeated table output before replacing the destination", async () => {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 110 * 188 } }), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxOutputBytes/);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});
