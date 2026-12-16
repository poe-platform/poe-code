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

for (const [codecName, pixFmt] of [['png', 'rgb24'], ['mjpeg', 'yuvj420p']] as const)
test(`MP4 artwork keeps its actual pixel format for stream usability: ${codecName}`, async () => {
  const doc = parseMp4(createSyntheticMp4({ frameCount: 1, includeAudio: true }));
  const data = codecName === 'mjpeg'
    // A JPEG SOF header establishes dimensions and 4:2:0 sampling without decoding.
    ? new Uint8Array([255,216,255,192,0,17,8,0,2,0,3,3,1,34,0,2,17,1,3,17,1,255,217])
    : Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAFUlEQVQI12NkYPjPwMDAwMDAxAADABErAQPyz1XMAAAAAElFTkSuQmCC', 'base64');
  const video = doc.tracks[0]!, sample = video.samples[0]!;
  const bytes = serializeMp4({ ...doc, tracks: [doc.tracks[1]!, { ...video,
    disposition: { attached_pic: 1 }, width: 3, height: 2,
    codecDescriptions: [{ formatFourCC: '\0\0\0\0', codecName, width: 3, height: 2 }],
    samples: [{ ...sample, data, size: data.length }]
  }] });
  const retained = await probeMp4Source({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } });
  const streams: MediaProbeSourceStream[] = [];
  for await (const stream of retained.streams) streams.push(stream);
  for (const result of [streams, probeMp4(bytes).streams]) {
    const picture = result.find(stream => stream.disposition?.attached_pic === 1)!;
    assert.equal(picture.codec_name, codecName);
    assert.equal(picture.pix_fmt, pixFmt);
  }
});
