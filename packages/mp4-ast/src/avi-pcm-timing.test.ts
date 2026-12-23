import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { parseAvi, probeAvi, serializeAvi } from "./containers/avi.js";
import { parseWav, serializeWav } from "./containers/adapters.js";

// FFmpeg 7.0.2: two 3x2 BGR24 frames at 4 fps and 6000 mono PCM16 samples at 8 kHz.
// Native ffprobe reports eleven 512-sample packets and a final 368-sample packet.
const fixture = new Uint8Array(gunzipSync(readFileSync(new URL("./fixtures/avi-pcm-timing.avi.gz", import.meta.url))));
const expectedPackets = Array.from({ length: 12 }, (_, index) => ({
  pts: index * 512, duration: index === 11 ? 368 : 512, size: index === 11 ? "736" : "1024"
}));

it("matches native AVI PCM packet timestamps including the short final packet", () => {
  const doc = parseAvi(fixture, { decodeAudio: false });
  const audio = doc.tracks[1]!;
  assert.equal(audio.timescale, 8000);
  assert.equal(audio.duration, 6000);
  assert.deepEqual(audio.samples.map(sample => ({
    pts: sample.pts, duration: sample.duration, size: String(sample.size)
  })), expectedPackets);
  assert.deepEqual(audio.samples.map(sample => sample.dts), expectedPackets.map(packet => packet.pts));
  const probe = probeAvi(fixture, { showPackets: true, decodeAudio: false });
  assert.deepEqual(probe.packets!.filter(packet => packet.stream_index === 1).map(packet => ({
    pts: packet.pts, duration: packet.duration, size: packet.size
  })), expectedPackets);
});

for (const [formatTag, channels, bits, blockAlign, full, tail] of [
  [1, 2, 16, 4, 256, 184],
  [1, 1, 8, 1, 1024, 736],
  [1, 2, 24, 6, 170, 122],
  [1, 2, 24, 8, 128, 92],
  [1, 2, 32, 8, 128, 92],
  [3, 2, 32, 8, 128, 92],
  [3, 2, 64, 16, 64, 46],
  [1, 2, 24, 0, 170, 122]
] as const) {
  it(`counts complete AVI PCM frames for tag ${formatTag}, ${channels} channels, ${bits} bits, alignment ${blockAlign}`, () => {
    const bytes = Buffer.from(fixture);
    const format = bytes.indexOf("strf", bytes.indexOf("auds")) + 8;
    bytes.writeUInt16LE(formatTag, format);
    bytes.writeUInt16LE(channels, format + 2);
    bytes.writeUInt16LE(blockAlign, format + 12);
    bytes.writeUInt16LE(bits, format + 14);
    const audio = parseAvi(bytes, { decodeAudio: false }).tracks[1]!;
    assert.deepEqual(audio.samples.map(sample => [sample.dts, sample.pts, sample.duration]),
      Array.from({ length: 12 }, (_, index) => [index * full, index * full, index === 11 ? tail : full]));
    assert.equal(audio.duration, 11 * full + tail);
  });
}

it("preserves PCM bytes and sample timing through AVI track reordering and WAV copy", () => {
  const doc = parseAvi(fixture, { decodeAudio: false });
  const audio = doc.tracks[1]!;
  const pcm = Buffer.alloc(6000 * 2);
  for (let index = 0; index < 6000; index++) pcm.writeInt16LE((index % 101 - 50) * 127, index * 2);
  assert.deepEqual(Buffer.concat(audio.samples.map(sample => sample.data)), pcm);
  for (const tracks of [doc.tracks, [...doc.tracks].reverse()]) {
    const copied = parseAvi(serializeAvi({ ...doc, tracks }), { decodeAudio: false });
    for (const [index, track] of tracks.entries()) {
      assert.deepEqual(copied.tracks[index]!.samples.map(sample => [sample.pts, sample.duration, sample.data]),
        track.samples.map(sample => [sample.pts, sample.duration, sample.data]));
    }
  }
  const wav = parseWav(serializeWav({ ...doc, tracks: [audio] }, { audioCodec: "copy" }), { decodeAudio: false });
  assert.equal(wav.tracks[0]!.duration, 6000);
  assert.deepEqual(Buffer.concat(wav.tracks[0]!.samples.map(sample => sample.data)), pcm);
});
