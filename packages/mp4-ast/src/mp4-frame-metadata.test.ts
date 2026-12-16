import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildEsdsBox, createSyntheticMp4, parseEsds, parseMp4, probeMp4, probeMp4Source, serializeMp4, type MediaProbeFrame, type MediaProbeSourceStream } from './index.js';

// Container descriptors may report only what the sample entry/configuration establishes.
// AAC channel_configuration 6 is 5.1; 7 is eight-channel 7.1, not seven channels.
for (const [format, channels, layout] of [
  ['mp4a', 1, 'mono'], ['mp4a', 2, 'stereo'], ['mp4a', 6, '5.1'],
  ['mp4a', 8, '7.1'], ['sowt', 6, undefined]
] as const) test(`MP4 frame channel metadata: ${format}/${channels}`, async () => {
  const doc = parseMp4(createSyntheticMp4({ frameCount: 1, includeAudio: true, channels: 2 }));
  const audio = doc.tracks[1]!;
  const bytes = serializeMp4({ ...doc, tracks: [{ ...audio, codecDescriptions: [{
    formatFourCC: format, codecName: format === 'mp4a' ? 'aac' : 'pcm_s16le',
    sampleRate: 44100, channels, bitsPerSample: 16,
    ...(format === 'mp4a' ? { esds: parseEsds(buildEsdsBox(44100, channels, 128000,
      new Uint8Array([0x12, (channels === 8 ? 7 : channels) << 3])).subarray(8)) } : {})
  }] }] });
  const source = await probeMp4Source({ size: bytes.length,
    async read(offset, length) { assert.ok(length <= 16384); return bytes.subarray(offset, offset + length); }
  }, { showFrames: true });
  const streams: MediaProbeSourceStream[] = [], frames: MediaProbeFrame[] = [];
  for await (const stream of source.streams) streams.push(stream);
  for await (const frame of source.frames!) frames.push(frame);
  const resident = probeMp4(bytes, { showFrames: true });
  for (const row of [...streams, ...frames, ...resident.streams, ...resident.frames!]) {
    assert.equal(row.channels, channels);
    assert.equal(row.channel_layout, layout);
  }
  assert.ok(frames.length > 0);
});

for (const configured of [false, true]) test(`MP4 pixel format requires codec metadata: configured=${configured}`, async () => {
  const doc = parseMp4(createSyntheticMp4({ frameCount: 1, includeAudio: false }));
  const video = doc.tracks[0]!;
  const bytes = serializeMp4({ ...doc, tracks: [{ ...video, codecDescriptions: configured
    ? video.codecDescriptions : [{ formatFourCC: 'jpeg', codecName: 'mjpeg', width: video.width, height: video.height }]
  }] });
  const source = await probeMp4Source({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } }, { showFrames: true, syncSamples() {
    const keys = new Set<number>();
    return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } };
  } });
  const rows: (MediaProbeSourceStream | MediaProbeFrame)[] = [];
  for await (const stream of source.streams) rows.push(stream);
  for await (const frame of source.frames!) rows.push(frame);
  const resident = probeMp4(bytes, { showFrames: true });
  for (const row of [...rows, ...resident.streams, ...resident.frames!]) {
    assert.equal(row.pix_fmt, configured ? 'yuv420p' : undefined);
  }
});
