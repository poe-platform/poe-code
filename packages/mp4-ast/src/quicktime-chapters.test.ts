import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { probeMp4, probeMp4Source } from './index.js';

// FFmpeg chapter fixtures; track.mp4 uses +disable_chpl, video.mp4 is independently encoded H.264.
const syncSamples = () => {
  const keys = new Set<number>();
  return { add(sample: number) { keys.add(sample); }, has(sample: number) { return keys.has(sample); } };
};
for (const name of ['track', 'many', 'long', 'video']) {
  for (const reader of ['resident', 'source']) it(`${reader} reads referenced QuickTime chapters: ${name}`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/chapters/${name}.mp4`, import.meta.url));
    const result = reader === 'resident' ? probeMp4(bytes) : await probeMp4Source({
      size: bytes.length,
      async read(offset, length) { assert.ok(length <= 16384); return bytes.subarray(offset, offset + Math.min(length, 31)); }
    }, { syncSamples });
    const chapters = [];
    for await (const chapter of result.chapters ?? []) chapters.push(chapter);
    const expected = name === 'video' ? [[0, 0.2, 'Opening'], [0.2, 0.5, 'Closing']] : name === 'track' ? [[0, 1, 'A'], [1, 3, 'B']] : name === 'long'
      ? [[0, 3, 'q'.repeat(270) + 'HELLO']]
      : Array.from({ length: 260 }, (_, i) => [i / 100, (i + 1) / 100, String(i)]);
    assert.deepEqual(chapters.map(ch => [Number(ch.start_time), Number(ch.end_time), ch.tags?.title]), expected);
    const streams = [];
    for await (const stream of result.streams) streams.push(stream);
    assert.equal(streams.length, 2);
    assert.equal(streams[0]!.codec_type, name === 'video' ? 'video' : 'audio');
    assert.equal(streams[1]!.codec_type, 'data');
    assert.equal(streams[1]!.codec_name, 'bin_data');
    assert.equal(streams[1]!.codec_tag_string, 'text');
  });
}

it('falls back to Nero chapters when the reference is missing or unresolved', async () => {
  for (const kind of ['missing', 'unresolved']) {
    const bytes = readFileSync(new URL('./fixtures/chapters/long.mp4', import.meta.url));
    const marker = bytes.indexOf(Buffer.from('chap'));
    assert.ok(marker > 0);
    if (kind === 'missing') bytes.write('xxxx', marker);
    else bytes.writeUInt32BE(9999, marker + 4);
    const resident = probeMp4(bytes);
    const source = await probeMp4Source({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } });
    for (const result of [resident, source]) {
      const chapters = [];
      for await (const chapter of result.chapters ?? []) chapters.push(chapter);
      assert.equal(chapters.length, 1);
      assert.equal(chapters[0]!.tags?.title, 'q'.repeat(255));
      const streams = [];
      for await (const stream of result.streams) streams.push(stream);
      assert.equal(streams[1]!.codec_type, 'subtitle');
      assert.equal(streams[1]!.codec_name, 'mov_text');
      assert.equal(streams[1]!.codec_tag_string, 'text');
    }
  }
});

it('keeps a referenced video track classified as video', async () => {
  const bytes = readFileSync(new URL('./fixtures/chapters/video.mp4', import.meta.url));
  const marker = bytes.indexOf(Buffer.from('chap'));
  assert.ok(marker > 0);
  bytes.writeUInt32BE(1, marker + 4);
  const source = await probeMp4Source({ size: bytes.length,
    async read(offset, length) { return bytes.subarray(offset, offset + length); }
  }, { syncSamples });
  for (const result of [probeMp4(bytes), source]) {
    const streams = [];
    for await (const stream of result.streams) streams.push(stream);
    assert.equal(streams[0]!.codec_type, 'video');
    assert.equal(streams[0]!.codec_name, 'h264');
    assert.equal(streams[1]!.codec_type, 'subtitle');
    assert.equal(streams[1]!.codec_name, 'mov_text');
  }
});
