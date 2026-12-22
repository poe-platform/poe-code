import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { parseMpegTs } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

// Compact FFmpeg 7.0.2 recordings; tests inspect packet fields without native tools.
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/mpegts-copyts.json", import.meta.url), "utf8")) as
  { input: string; pts: number[]; pcr: number[] }[];

// Inspect wire timestamps: parseMpegTs normalizes the presentation timeline.
function clocks(bytes: Uint8Array) {
  const pts: number[] = [];
  const pcr: number[] = [];
  let clockPid: number | undefined;
  let streamPid: number | undefined;
  for (let offset = 0; offset < bytes.length; offset += 188) {
    const packet = Buffer.from(bytes.subarray(offset, offset + 188));
    assert.equal(packet[0], 0x47);
    const pid = packet.readUInt16BE(1) & 8191;
    const adaptation = (packet[3]! >> 4) & 3;
    let payload = 4 + (adaptation & 2 ? 1 + packet[4]! : 0);
    if (pid === 0x1000) {
      payload += 1 + packet[payload]!;
      clockPid = packet.readUInt16BE(payload + 8) & 8191;
      streamPid = packet.readUInt16BE(payload + 13) & 8191;
    }
    if (pid !== streamPid) continue;
    if (adaptation & 2 && packet[4]! >= 7 && packet[5]! & 16) {
      assert.equal(pid, clockPid);
      pcr.push((packet.readUInt32BE(6) * 2 + (packet[10]! >> 7)) * 300 +
        ((packet[10]! & 1) << 8) + packet[11]!);
    }
    if (packet[1]! & 64 && adaptation & 1) {
      assert.equal(packet.readUIntBE(payload, 3), 1);
      const time = packet.subarray(payload + 9, payload + 14);
      pts.push((time[0]! & 14) * 536870912 + time[1]! * 4194304 +
        (time[2]! & 254) * 16384 + time[3]! * 128 + (time[4]! >> 1));
    }
  }
  return { pts, pcr };
}


async function run(input: Buffer, values: string[], sync: boolean, limits = {}) {
  const volume = Volume.fromJSON({ "/in": input, "/out.ts": "KEEP" });
  const args = ["-y", "-i", "/in", "-c", "copy", ...values, "/out.ts"];
  let stderr = "";
  const success = sync ? evalSyncFfmpeg(args, undefined, () => input,
    (path, bytes) => { volume.writeFileSync(path, bytes); return true; }) === "" :
    (await executeWithVolume(createFfmpegCommand({ limits }), {
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume)).exitCode === 0;
  return { success, stderr, volume };
}

for (const sync of [false, true]) {
  for (const fixture of fixtures) {
    it(`mpegts_copyts preserves ${fixture.input} clocks and payloads (sync=${sync})`, async () => {
      const input = readFileSync(new URL(`./fixtures/${fixture.input}`, import.meta.url));
      const baseline = await run(input, [], sync);
      assert.equal(baseline.success, true, baseline.stderr);
      const original = baseline.volume.readFileSync("/out.ts") as Buffer;
      for (const value of ["1", "0", "-1"]) {
        const result = await run(input, ["-mpegts_copyts", value], sync);
        assert.equal(result.success, true, result.stderr);
        const bytes = result.volume.readFileSync("/out.ts") as Buffer;
        if (value !== "1") {
          assert.deepEqual(bytes, original);
          continue;
        }
        assert.deepEqual(clocks(bytes), { pts: fixture.pts, pcr: fixture.pcr });
        assert.deepEqual(clocks(original).pts.map(pts => pts - 126000), fixture.pts);
        assert.deepEqual(parseMpegTs(bytes).tracks.map(track => track.samples.map(s => Buffer.from(s.data))),
          parseMpegTs(original).tracks.map(track => track.samples.map(s => Buffer.from(s.data))));
        assert.equal(bytes.length, original.length);
      }
    });
  }
  for (const value of ["2", "-2", "0.5", "NaN", "Infinity", "bad", ""]) {
    it(`rejects mpegts_copyts ${JSON.stringify(value)} before writing (sync=${sync})`, async () => {
      const input = readFileSync(new URL(`./fixtures/${fixtures[0]!.input}`, import.meta.url));
      const result = await run(input, ["-mpegts_copyts", value], sync);
      assert.equal(result.success, false);
      assert.equal(result.volume.readFileSync("/out.ts", "utf8"), "KEEP");
    });
  }
}

it("mpegts_copyts is output scoped and independent of global copyts", async () => {
  const input = readFileSync(new URL(`./fixtures/${fixtures[0]!.input}`, import.meta.url));
  const result = await run(input, ["-mpegts_copyts", "1", "/copy.ts", "-c", "copy"], false);
  assert.equal(result.success, true, result.stderr);
  assert.equal(clocks(result.volume.readFileSync("/copy.ts") as Buffer).pts[0], 0);
  assert.equal(clocks(result.volume.readFileSync("/out.ts") as Buffer).pts[0], 126000);
  const global = await run(input, ["-copyts"], false);
  assert.equal(global.success, true, global.stderr);
  assert.equal(clocks(global.volume.readFileSync("/out.ts") as Buffer).pts[0], 126000);
});

it("mpegts_copyts retains the output budget and preserves existing destinations on failure", async () => {
  const input = readFileSync(new URL(`./fixtures/${fixtures[0]!.input}`, import.meta.url));
  const result = await run(input, ["-mpegts_copyts", "1"], false, { maxOutputBytes: 188 });
  assert.equal(result.success, false);
  assert.match(result.stderr, /maxOutputBytes/);
  assert.equal(result.volume.readFileSync("/out.ts", "utf8"), "KEEP");
});

it("mpegts_copyts shifts the constant-rate PCR origin while preserving padding and clock deltas", async () => {
  const input = readFileSync(new URL(`./fixtures/${fixtures[0]!.input}`, import.meta.url));
  const baseline = await run(input, ["-muxrate", "500000"], false);
  const copied = await run(input, ["-muxrate", "500000", "-mpegts_copyts", "1"], false);
  assert.equal(baseline.success, true, baseline.stderr);
  assert.equal(copied.success, true, copied.stderr);
  const original = baseline.volume.readFileSync("/out.ts") as Buffer;
  const bytes = copied.volume.readFileSync("/out.ts") as Buffer;
  const before = clocks(original);
  const after = clocks(bytes);
  assert.equal(bytes.length, original.length);
  assert.deepEqual(after.pts, before.pts.map(value => value - 126000));
  assert.deepEqual(after.pcr, before.pcr.map(value => (value - 126000 * 300 + 2 ** 33 * 300) % (2 ** 33 * 300)));
});
