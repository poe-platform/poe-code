import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMp4 } from "./mp4.js";
import { serializeMpegTs } from "./containers/mpegts.js";
import cases from "./fixtures/mpegts-sdt.json" with { type: "json" };

function inspect(bytes: Uint8Array) {
  const positions: number[] = [];
  const sections: Uint8Array[] = [];
  const unchanged = createHash("sha256");
  for (let offset = 0; offset < bytes.length; offset += 188) {
    const packet = bytes.subarray(offset, offset + 188);
    assert.equal(packet[0], 0x47);
    const pid = ((packet[1]! & 31) << 8) | packet[2]!;
    if (pid !== 17) { unchanged.update(packet); continue; }
    assert.equal(packet[3]! & 15, positions.length % 16);
    positions.push(offset / 188);
    sections.push(packet.subarray(4));
  }
  for (const section of sections) assert.deepEqual(section, sections[0]);
  return { positions, unchangedSha256: unchanged.digest("hex") };
}

// Recorded FFmpeg 7.0.2 default SDT packet positions. The digest preserves every
// non-SDT packet, including media, timestamps, PAT and PMT. The video digest
// includes native Annex B parameter ordering and three-byte slice prefixes.
for (const row of cases) {
  it(`repeats default SDT on the ${row.kind} output clock`, () => {
    const input = readFileSync(new URL(`./fixtures/mpegts-sdt-${row.kind}.mp4`, import.meta.url));
    const doc = parseMp4(input, { decodeFrames: false, decodeAudio: false });
    const selected = { ...doc, tracks: doc.tracks.filter(track => track.type === row.kind) };
    assert.deepEqual(inspect(serializeMpegTs(selected)), {
      positions: row.positions, unchangedSha256: row.unchangedSha256
    });
  });
}

const source = parseMp4(readFileSync(new URL("./fixtures/mpegts-sdt-video.mp4", import.meta.url)), { decodeFrames: false, decodeAudio: false });
const video = { ...source, tracks: source.tracks.filter(track => track.type === "video") };

it("uses decode time, repeats across gaps, and wraps SDT continuity", () => {
  const track = video.tracks[0]!;
  const doc = { ...video, tracks: [{ ...track, samples: Array.from({ length: 18 }, (_, i) => ({
    ...track.samples[0]!, dts: (10 + i) * track.timescale, pts: (50 - i) * track.timescale
  })) }] };
  assert.equal(inspect(serializeMpegTs(doc)).positions.length, 18);
});

it("repeats SDT during constant-rate padding using emitted bytes", () => {
  const muxRate = 500000;
  const track = video.tracks[0]!;
  const sparse = { ...video, tracks: [{ ...track, samples: [track.samples[0]!, track.samples.at(-1)!] }] };
  const positions = inspect(serializeMpegTs(sparse, { muxRate })).positions;
  assert.equal(positions.length, 3);
  for (let i = 1; i < positions.length; i++) {
    const interval = (positions[i]! - positions[i - 1]!) * 188 * 8 / muxRate;
    assert.ok(Math.abs(interval - 0.5) < 2 * 188 * 8 / muxRate, String(interval));
  }
});

it("charges repeated table packets to CPU, output and memory budgets", () => {
  const bytes = serializeMpegTs(video);
  const oldSize = bytes.length - 2 * 188;
  assert.throws(() => serializeMpegTs(video, { limits: { maxOutputBytes: oldSize } }), /maxOutputBytes/);
  // Both retained packets and the final contiguous output coexist, plus the
  // five-byte PMT stream entry. The extra SDT packets count in both copies.
  assert.throws(() => serializeMpegTs(video, { limits: { maxMemoryBytes: bytes.length * 2 + 4 } }), /maxMemoryBytes/);
  assert.throws(() => serializeMpegTs(video, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});
