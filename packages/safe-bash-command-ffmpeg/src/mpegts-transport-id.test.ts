import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/mpegts-muxdelay.m4a", import.meta.url));

async function run(args: string[], sync: boolean, options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  const command = ["-y", "-v", "error", "-i", "/in", ...(sync ? ["-vn"] : ["-map", "0:a"]), "-c", "copy", ...args, "-f", "mpegts", "/out"];
  if (sync) {
    const result = evalSyncFfmpeg(command, undefined, path => volume.readFileSync(path) as Buffer,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
    return { volume, success: result === "", stderr: result };
  }
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: command, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { volume, success: result.exitCode === 0, stderr };
}

function inspect(bytes: Buffer, id: number) {
  const counts = new Map<number, number>();
  for (let offset = 0; offset < bytes.length; offset += 188) {
    const packet = bytes.subarray(offset, offset + 188);
    assert.equal(packet[0], 0x47);
    const pid = packet.readUInt16BE(1) & 8191;
    if (pid !== 0 && pid !== 17) continue;
    counts.set(pid, (counts.get(pid) ?? 0) + 1);
    const start = 5 + packet[4]!;
    const section = packet.subarray(start, start + 3 + (packet.readUInt16BE(start + 1) & 4095));
    assert.equal(section.readUInt16BE(3), id);
    assert.equal(section.readUInt16BE(pid === 0 ? 8 : 11), 1, "service ID");
    if (pid === 17) assert.equal(section.readUInt16BE(8), 65281, "original network ID");
    let crc = 0xffffffff;
    for (const byte of section) {
      crc ^= byte << 24;
      for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
    }
    assert.equal(crc >>> 0, 0, "valid section CRC");
  }
  assert.equal(counts.get(0), 3);
  assert.equal(counts.get(17), 2);
}

// Recorded FFmpeg 7.0.2 output hashes cover every packet, including unchanged
// PMT, PCR, timestamps and AAC payload. No native tool is needed at test time.
for (const sync of [false, true]) {
  for (const [value, hash] of [
    [undefined, "9126cc1076807a4f811ae0aa1feb5e958f2e6897b97d4be35d9237d57d86a787"],
    ["514", "408eb3e178ac4cb1580a32465ca91abbb0c0ba78a2a6676cfdb55f829e2489bd"]
  ]) {
    it(`matches recorded transport ID ${value ?? "default"} (sync=${sync})`, async () => {
      const { volume, success, stderr } = await run(value ? ["-mpegts_transport_stream_id", value] : [], sync);
      assert.ok(success, stderr);
      const bytes = volume.readFileSync("/out") as Buffer;
      inspect(bytes, Number(value ?? 1));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), hash);
    });
  }
  it(`rejects invalid transport IDs before replacing output (sync=${sync})`, async () => {
    for (const value of ["0", "-1", "65536", "1.5", "NaN", "Infinity", "bad", ""]) {
      const { volume, success, stderr } = await run(["-mpegts_transport_stream_id", value], sync);
      assert.equal(success, false, value);
      if (!sync) {
        assert.ok(stderr);
        assert.match(stderr, /mpegts_transport_stream_id/);
      }
      assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    }
  });
}

it("scopes the transport ID to each output", async () => {
  const { volume, success, stderr } = await run([
    "-mpegts_transport_stream_id", "514", "-f", "mpegts", "/first", "-c", "copy"
  ], false);
  assert.ok(success, stderr);
  inspect(volume.readFileSync("/first") as Buffer, 514);
  inspect(volume.readFileSync("/out") as Buffer, 1);
});

it("enforces budgets before publishing transport ID changes", async () => {
  for (const limits of [{ maxOutputBytes: 100 }, { maxMemoryBytes: 100 }]) {
    const { volume, success, stderr } = await run(["-mpegts_transport_stream_id", "514"], false, { limits });
    assert.equal(success, false);
    assert.ok(stderr);
    assert.match(stderr, /maxOutputBytes|maxMemoryBytes/);
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
  }
});
