import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { crc32Be } from "safe-bash-checksum-engine/crc32-be";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./fixtures/mpegts-mp3.json" with { type: "json" };

// FFmpeg 7.0.2 recordings for MPEG-1/2 Layer III, with default and zero mux delay.
for (const sync of [false, true]) {
  for (const fixture of fixtures) {
    it(`copies ${fixture.input} with MPEG audio signaling (${fixture.pts[0]}, sync=${sync})`, async () => {
      const input = readFileSync(new URL(`./fixtures/${fixture.input}`, import.meta.url));
      const volume = Volume.fromJSON({ "/in": input });
      if (sync) {
        const args = [...fixture.args];
        args.splice(args.indexOf("-map"), 2, "-vn");
        assert.equal(evalSyncFfmpeg(args, undefined,
          path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand(), {
          args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        } as never, volume);
        assert.equal(result.exitCode, 0, stderr);
      }
      const bytes = volume.readFileSync("/out") as Buffer;
      const payloads: Buffer[] = [];
      const pts: number[] = [];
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
          assert.equal(packet[start + 12], fixture.streamType);
          const length = 3 + (packet.readUInt16BE(start + 1) & 4095);
          assert.equal(crc32Be(packet.subarray(start, start + length), 0xffffffff), 0);
          pmtCount++;
        }
        if (pid !== 256) continue;
        if (packet[1]! & 64) {
          assert.equal(packet.readUIntBE(start, 4), 0x1c0);
          lengths.push(packet.readUInt16BE(start + 4));
          const time = packet.subarray(start + 9, start + 14);
          pts.push((time[0]! & 14) * 536870912 + time[1]! * 4194304 +
            (time[2]! & 254) * 16384 + time[3]! * 128 + (time[4]! >> 1));
          start += 9 + packet[start + 8]!;
        }
        payloads.push(packet.subarray(start));
      }
      assert.equal(pmtCount, fixture.pmtCount);
      assert.deepEqual(pts, fixture.pts);
      assert.deepEqual(lengths, fixture.lengths);
      assert.equal(createHash("sha256").update(Buffer.concat(payloads)).digest("hex"), fixture.payload);
    });
  }
}

it("rejects oversized MPEG audio output before replacing the destination", async () => {
  const fixture = fixtures[0]!;
  const volume = Volume.fromJSON({
    "/in": readFileSync(new URL(`./fixtures/${fixture.input}`, import.meta.url)), "/out": "KEEP"
  });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: 188 } }), {
    args: ["-y", ...fixture.args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxOutputBytes/);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});
