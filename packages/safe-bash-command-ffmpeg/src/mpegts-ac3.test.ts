import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/mpegts-ac3.mp4", import.meta.url));

for (const sync of [false, true]) {
  it(`copies AC-3 into MPEG-TS without AAC headers (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/in": input });
    const args = ["-v", "error", "-i", "/in", ...(sync ? ["-vn"] : ["-map", "0:a"]), "-c", "copy", "-f", "mpegts", "/out"];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined,
        path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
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
    const payloads: Buffer[] = [];
    const lengths: number[] = [];
    let pmtCount = 0;
    for (let offset = 0; offset < bytes.length; offset += 188) {
      const packet = bytes.subarray(offset, offset + 188);
      assert.equal(packet[0], 0x47);
      const pid = packet.readUInt16BE(1) & 8191;
      const adaptation = packet[3]! >> 4 & 3;
      if (!(adaptation & 1)) continue;
      let start = 4 + (adaptation & 2 ? 1 + packet[4]! : 0);
      if (pid === 4096) {
        start += 1 + packet[start]!;
        assert.equal(packet[start + 12], 0x81);
        pmtCount++;
      }
      if (pid !== 256) continue;
      if (packet[1]! & 64) {
        assert.equal(packet.readUIntBE(start, 4), 0x1bd);
        lengths.push(packet.readUInt16BE(start + 4));
        start += 9 + packet[start + 8]!;
      }
      payloads.push(packet.subarray(start));
    }
    // Recorded FFmpeg 7.0.2 lengths and all ten untouched 384-byte AC-3 frames.
    assert.equal(pmtCount, 2);
    assert.deepEqual(lengths, [2696, 1160]);
    const payload = Buffer.concat(payloads);
    assert.equal(payload.length, 3840);
    for (let offset = 0; offset < payload.length; offset += 384) assert.equal(payload.readUInt16BE(offset), 0x0b77);
    assert.equal(createHash("sha256").update(payload).digest("hex"),
      "dfce61b0e005802a63fd877e6d5a7da82d91b356822783bedd0016e69dc37d34");
  });
}
