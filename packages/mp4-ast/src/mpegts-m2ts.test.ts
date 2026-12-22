import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMp4 } from "./mp4.js";
import { parseMpegTs, serializeMpegTs } from "./containers/mpegts.js";
import reference from "./fixtures/mpegts-m2ts.json" with { type: "json" };

const source = parseMp4(readFileSync(new URL("./fixtures/mpegts-sdt-video.mp4", import.meta.url)), {
  decodeFrames: false, decodeAudio: false
});
const video = { ...source, tracks: source.tracks.filter(track => track.type === "video") };

// Arrival prefixes and PSI sections recorded from FFmpeg 7.0.2, -map 0:v -c copy
// -mpegts_m2ts_mode 1 -f mpegts. Inspect the wire format without native tools.
it("writes native M2TS arrival prefixes, program tables and final null packets", () => {
  const control = serializeMpegTs(video);
  assert.deepEqual(serializeMpegTs(video, { mpegtsM2tsMode: false }), control);
  const bytes = Buffer.from(serializeMpegTs(video, { mpegtsM2tsMode: true }));
  assert.equal(control.length, 55 * 188);
  assert.equal(bytes.length, 64 * 192);
  const counts = new Map<number, number>();
  for (let index = 0; index < 64; index++) {
    const offset = index * 192;
    assert.equal(bytes.readUInt32BE(offset), reference.prefixes[index]);
    const packet = bytes.subarray(offset + 4, offset + 192);
    assert.equal(packet[0], 0x47);
    const pid = packet.readUInt16BE(1) & 8191;
    counts.set(pid, (counts.get(pid) ?? 0) + 1);
    if (index >= 55) {
      assert.deepEqual(packet.subarray(0, 4), Buffer.from([0x47, 0x1f, 0xff, 0x10]));
      assert.ok(packet.subarray(4).every(byte => byte === 0xff));
    } else if (pid === 0 || pid === 256) {
      const start = 5 + packet[4]!;
      const end = start + 3 + (packet.readUInt16BE(start + 1) & 4095);
      assert.equal(packet.subarray(start, end).toString("hex"), pid === 0 ? reference.patHex : reference.pmtHex);
      assert.equal(packet[3], control[index * 188 + 3]);
    } else {
      // Payload, PCR, PES timestamps, continuity and SDT must remain unchanged.
      const previous = Buffer.from(control.subarray(index * 188, (index + 1) * 188));
      if (pid === 4113) { previous[1] = (previous[1]! & 0xe0) | 0x10; previous[2] = 0x11; }
      assert.deepEqual(packet, previous);
    }
  }
  assert.deepEqual([...counts], [[17, 3], [0, 12], [256, 12], [4113, 28], [8191, 9]]);
  const parsed = parseMpegTs(bytes, { decodeFrames: false, decodeAudio: false });
  assert.equal(parsed.programs[0]!.pmtPid, 256);
  assert.deepEqual(parsed.programs[0]!.streamPids, [4113]);
  assert.equal(parsed.tracks[0]!.samples.length, video.tracks[0]!.samples.length);
});

it("accounts for arrival prefixes, padding and the contiguous output before allocating", () => {
  assert.throws(() => serializeMpegTs(video, { mpegtsM2tsMode: true, limits: { maxOutputBytes: 64 * 192 - 1 } }), /maxOutputBytes/);
  assert.throws(() => serializeMpegTs(video, { mpegtsM2tsMode: true, limits: { maxMemoryBytes: 55 * 188 + 64 * 192 - 1 } }), /maxMemoryBytes/);
  assert.throws(() => serializeMpegTs(video, { mpegtsM2tsMode: true, limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});

it("pads across the 32-packet boundary, including an already aligned stream", () => {
  const track = video.tracks[0]!;
  for (const [samples, patPeriod, sdtPeriod, packets, padded] of [
    [9, 0.3, 0.5, 31, 32], [11, 1, 1, 32, 64], [11, 1, 0.5, 33, 64]
  ] as const) {
    const doc = { ...video, tracks: [{ ...track, samples: track.samples.slice(0, samples) }] };
    const options = { patPeriod, sdtPeriod };
    assert.equal(serializeMpegTs(doc, options).length, packets * 188);
    assert.equal(serializeMpegTs(doc, { ...options, mpegtsM2tsMode: true }).length, padded * 192);
  }
});

it("assigns separate Blu-ray video and audio PID ranges in mapped order", () => {
  const bytes = serializeMpegTs({ ...source, tracks: [...source.tracks].reverse() }, {
    mpegtsM2tsMode: true, mpegtsStartPid: 384, mpegtsPmtStartPid: 4097
  });
  const parsed = parseMpegTs(bytes, { decodeFrames: false, decodeAudio: false });
  assert.equal(parsed.programs[0]!.pmtPid, 256);
  assert.equal(parsed.programs[0]!.pcrPid, 4113);
  assert.deepEqual(parsed.programs[0]!.streamPids, [4352, 4113]);
});
