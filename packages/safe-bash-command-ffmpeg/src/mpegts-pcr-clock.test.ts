import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/mpegts-pid.m4a", import.meta.url));
const args = ["-y", "-v", "error", "-i", "/in", "-c", "copy", "-muxrate", "750000", "-pcr_period", "100", "-f", "mpegts", "/out"];

// The serializer owns the period matrix. Check both command paths on recorded AAC.
for (const sync of [false, true]) {
  it(`inserts PCR between AAC PES starts and at random access (sync=${sync})`, async () => {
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
    const clocks: number[][] = [];
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const p = bytes.subarray(offset, offset + 188);
      assert.equal(p[0], 0x47);
      if (!(p[3]! & 32) || p[4]! < 7 || !(p[5]! & 16)) continue;
      assert.equal(p.readUInt16BE(1) & 8191, 256);
      const base = p.readUInt32BE(6) * 2 + (p[10]! >> 7);
      clocks.push([offset / 188, base * 300 + ((p[10]! & 1) << 8) + p[11]!]);
    }
    // FFmpeg 7.0.2: 100 ms at 750 kb/s, including additional random-access PCRs.
    assert.deepEqual(clocks, [
      [3, 19065600], [52, 21718656], [102, 24425856], [149, 26970624],
      [152, 27133056], [202, 29840256], [253, 32601600], [302, 35254656], [309, 35633664]
    ]);
  });
}

it("rejects transport output over budget before replacing the destination", async () => {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 315 * 188 - 1 } }), {
    args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxOutputBytes/);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});
