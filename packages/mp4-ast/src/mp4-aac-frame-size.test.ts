import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { buildEsdsBox, parseAudioSpecificConfig, parseEsds, parseMp4, probeMp4, probeMp4Source, serializeMp4, type MediaProbeFrame, type MediaProbePacket } from './index.js';

// Recorded FFprobe 5.1.4: AAC-LC decodes full transforms even when the last
// packet covers fewer samples on the presentation timeline.
for (const [file, count, rate, lastDuration] of [
  ['aac-copy.m4a', 34, 48000, 768],
  ['fragmented-aac.mp4', 12, 22050, 785]
] as const) for (const route of ['buffer', 'source']) {
  test(`AAC-LC frame size is independent of packet duration: ${file}, ${route}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/${file}`, import.meta.url));
    const options = { showPackets: true, showFrames: true, decodeAudio: false, limits: {
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
    } };
    const probe = route === 'buffer' ? probeMp4(bytes, options)
      : await probeMp4Source({ size: bytes.length, async read(offset, length) {
        return bytes.subarray(offset, offset + length);
      } }, options);
    const packets: MediaProbePacket[] = [], frames: MediaProbeFrame[] = [];
    for await (const packet of probe.packets!) packets.push(packet);
    for await (const frame of probe.frames!) frames.push(frame);
    assert.equal(frames.length, count);
    assert.deepEqual(frames.map(frame => frame.nb_samples), Array(count).fill(1024));
    assert.equal(packets.length, count + (file === 'aac-copy.m4a' ? 1 : 0));
    assert.equal(packets.at(-1)!.duration, lastDuration);
    assert.equal(frames.at(-1)!.duration, lastDuration);
    for await (const stream of probe.streams) assert.equal(stream.time_base, `1/${rate}`);
    assert.deepEqual(frames.map(frame => [frame.pts, frame.pkt_dts]),
      Array.from({ length: count }, (_, i) => [i * 1024, i * 1024]));
    if (file === 'aac-copy.m4a') {
      assert.equal(packets[0]!.pts, -1024);
      assert.equal(packets[0]!.side_data_list?.[0]?.skip_samples, 1024);
    }
  });
}

test('AAC-LC transform size follows frameLengthFlag, including explicit sample rates', () => {
  for (const [hex, samples] of [['1188', 1024], ['1388', 1024], ['118c', 960], ['17805dc014', 960]] as const) {
    assert.equal(parseAudioSpecificConfig(Buffer.from(hex, 'hex')).samplesPerFrame, samples);
  }
  for (const hex of ['', '11', '1780', '2988']) {
    assert.equal(parseAudioSpecificConfig(Buffer.from(hex, 'hex')).samplesPerFrame, undefined);
  }
});

for (const samples of [1024, 960]) test(`AAC-LC ${samples}-sample transforms retain partial priming edits`, async () => {
  const doc = parseMp4(readFileSync(new URL('./fixtures/aac-copy.m4a', import.meta.url)), { decodeAudio: false });
  const track = doc.tracks[0]!, codec = track.codecDescriptions[0]!;
  const bytes = serializeMp4({ ...doc, tracks: [{ ...track,
    editList: track.editList!.map(edit => ({ ...edit, mediaTime: 256 })),
    codecDescriptions: [{ ...codec, rawStsdEntryBytes: undefined, esds: parseEsds(buildEsdsBox(48000, 1, 128000,
      new Uint8Array([0x11, samples === 960 ? 0x8c : 0x88])).subarray(8)) }]
  }] });
  const source = await probeMp4Source({ size: bytes.length, async read(offset, length) {
    return bytes.subarray(offset, offset + length);
  } }, { showFrames: true });
  const frames: MediaProbeFrame[] = [];
  for await (const frame of source.frames!) frames.push(frame);
  for (const rows of [frames, probeMp4(bytes, { showFrames: true, decodeAudio: false }).frames!]) {
    assert.equal(rows[0]!.pts, 0);
    assert.equal(rows[0]!.nb_samples, samples - 256);
    assert.equal(rows.at(-1)!.nb_samples, samples);
  }
});
