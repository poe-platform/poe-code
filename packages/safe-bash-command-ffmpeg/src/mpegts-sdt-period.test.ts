import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = readFileSync(new URL("./fixtures/mpegts-muxdelay.m4a", import.meta.url));

function inspect(bytes: Buffer) {
  const tables = new Map<number, number[]>([[0, []], [17, []], [4096, []]]);
  const sections = new Map<number, Buffer>();
  const media: Buffer[] = [];
  assert.equal(bytes.length % 188, 0);
  for (let offset = 0; offset < bytes.length; offset += 188) {
    const packet = bytes.subarray(offset, offset + 188);
    assert.equal(packet[0], 0x47);
    const pid = packet.readUInt16BE(1) & 8191;
    const rows = tables.get(pid);
    if (!rows) { media.push(packet); continue; }
    assert.ok(packet[1]! & 64);
    assert.equal(packet[3]! & 15, rows.length % 16, "table continuity");
    let pos = 4 + (packet[3]! & 32 ? 1 + packet[4]! : 0);
    pos += 1 + packet[pos]!;
    const section = packet.subarray(pos, pos + 3 + (packet.readUInt16BE(pos + 1) & 4095));
    let crc = 0xffffffff;
    for (const byte of section) {
      crc ^= byte << 24;
      for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
    }
    assert.equal(crc >>> 0, 0, "valid section CRC");
    if (sections.has(pid)) assert.deepEqual(section, sections.get(pid));
    else sections.set(pid, section);
    rows.push(media.length);
  }
  assert.equal(sections.get(17)![0], 0x42);
  assert.equal(sections.get(17)!.readUInt16BE(11), 1);
  return { sdt: tables.get(17), pat: tables.get(0), pmt: tables.get(4096),
    mediaHash: createHash("sha256").update(Buffer.concat(media)).digest("hex") };
}

async function run(args: string[], sync = false, options: FfmpegCommandsOptions = {}) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  const command = ["-y", "-v", "error", "-i", "/in", ...(sync ? [] : ["-map", "0:a"]), "-c", "copy", ...args, "-f", "mpegts", "/out"];
  if (sync) {
    const result = evalSyncFfmpeg(command, undefined,
      path => volume.readFileSync(path) as Buffer,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; });
    return { volume, success: result === "", stderr: "" };
  }
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    args: command, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  return { volume, success: result.exitCode === 0, stderr };
}

// Recorded FFmpeg 7.0.2 AAC copy results. Positions count elementary TS packets;
// hashes cover their complete bytes, including timestamps, PCR and payload.
for (const sync of [false, true]) {
  for (const [delay, period, sdt] of [
    [undefined, undefined, [0, 32]], [undefined, "0.1", [0, 16, 32]],
    ["0", undefined, [0, 47]], ["0", "0.5", [0, 47]], ["0", "1", [0]],
    ["0", "0", Array.from({ length: 66 }, (_, i) => i)],
    ["0", "500ms", [0, 47]], ["0", "00:00:00.5", [0, 47]]
  ] as const) {
    it(`matches recorded SDT cadence at delay=${delay}, period=${period} (sync=${sync})`, async () => {
      const { volume, success, stderr } = await run([
        ...(delay === undefined ? [] : ["-muxdelay", delay]),
        ...(period === undefined ? [] : ["-sdt_period", period])
      ], sync);
      assert.ok(success, stderr);
      const pat = delay === "0" ? [0, 9, 19, 29, 39, 49, 59] : [0, 16, 32];
      assert.deepEqual(inspect(volume.readFileSync("/out") as Buffer), {
        sdt, pat, pmt: pat, mediaHash: delay === "0"
          ? "31330c77f9feb26f12dc0e67bbfb9d7d4bbc1fbb05b108b73a3ab6614afa97c0"
          : "74d864286f4db24cf9031e28930c02bacf4e8f760fdadf8f0a3860fccd25732f"
      });
    });
  }
  for (const value of ["-1", "NaN", "Infinity", "bad", ""]) {
    it(`rejects invalid SDT period ${JSON.stringify(value)} before publication (sync=${sync})`, async () => {
      const { volume, success, stderr } = await run(["-sdt_period", value], sync);
      assert.equal(success, false);
      if (!sync) assert.match(stderr, /sdt_period/);
      assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    });
  }
}

it("scopes SDT cadence to each output independently of PAT/PMT", async () => {
  const { volume, success, stderr } = await run([
    "-muxdelay", "0", "-sdt_period", "1", "-pat_period", "0", "-f", "mpegts", "/first",
    "-c", "copy", "-muxdelay", "0"
  ]);
  assert.ok(success, stderr);
  const first = inspect(volume.readFileSync("/first") as Buffer);
  assert.deepEqual(first.sdt, [0]);
  assert.equal(first.pat!.length, 66);
  assert.deepEqual(first.pat, first.pmt);
  const second = inspect(volume.readFileSync("/out") as Buffer);
  assert.deepEqual(second.sdt, [0, 47]);
  assert.deepEqual(second.pat, [0, 9, 19, 29, 39, 49, 59]);
  assert.equal(first.mediaHash, second.mediaHash);
});

it("rejects extra SDT bytes before replacing an existing output", async () => {
  const args = ["-muxdelay", "0", "-sdt_period", "0"];
  const { volume, success, stderr } = await run(args, false, { limits: { maxOutputBytes: 16000 } });
  assert.equal(success, false);
  assert.match(stderr, /maxOutputBytes/);
  assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
});
