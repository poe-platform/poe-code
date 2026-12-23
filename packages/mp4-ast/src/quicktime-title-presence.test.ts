import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createSyntheticMp4, parseMp4, serializeMp4 } from './mp4.js';
import { MediaBudgetTracker } from './types.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/quicktime-title-presence.json', import.meta.url), 'utf8')) as {
  inputHex: string;
  cases: { name: string; args: string[]; samples: { dts: number; pts: number; duration: number; title: string }[]; neroCount: number }[];
};
const input = parseMp4(Buffer.from(fixture.inputHex, 'hex'));
const audio = input.tracks.filter(track => track.type === 'audio');
for (const mode of [{ faststart: true }, { faststart: false }, { fragmented: true }]) {
  for (const row of fixture.cases) it(`preserves QuickTime title presence: ${row.name} ${JSON.stringify(mode)}`, () => {
    // The command mapper preserves absent titles as an explicit tag dictionary.
    const chapters = input.chapters!.map((chapter, index) => {
      let title = row.args.includes('-map_metadata') ? undefined : chapter.title;
      const option = row.args.indexOf(`-metadata:c:${index}`);
      if (option !== -1) title = row.args[option + 1]!.slice('title='.length) || undefined;
      return { ...chapter, title: title ?? '', tags: title === undefined ? {} : { title } };
    });
    const result = parseMp4(serializeMp4({ ...input, tracks: audio, chapters }, {
      ...mode, disableChpl: row.args.includes('+disable_chpl')
    }));
    const track = result.tracks.find(track => track.handlerType === 'text');
    assert.equal(Boolean(track), row.samples.length > 0);
    assert.deepEqual(track?.samples.map(sample => ({
      dts: sample.dts, pts: sample.pts, duration: sample.duration,
      title: new TextDecoder().decode(sample.data.subarray(2))
    })) ?? [], row.samples);
    const moov = result.boxes!.find(box => box.type === 'moov')!;
    const nero = moov.children!.find(box => box.type === 'udta')?.children?.find(box => box.type === 'chpl');
    assert.equal(nero?.payload[8] ?? 0, row.neroCount);
    const reference = moov.children!.find(box => box.type === 'trak')!.children!
      .find(box => box.type === 'tref')?.children?.find(box => box.type === 'chap');
    assert.equal(Boolean(reference), Boolean(track));
    assert.deepEqual(result.tracks.find(track => track.type === 'audio')!.samples.map(sample => Array.from(sample.data)),
      audio[0]!.samples.map(sample => Array.from(sample.data)));
    if (row.name === 'no-chpl') assert.equal(result.chapters, undefined);
  });
}

it('distinguishes an explicit empty title from absent title metadata', () => {
  const chapters = input.chapters!.map((chapter, index) => ({ ...chapter, title: '',
    tags: index === 0 ? {} : index === 1 ? { TITLE: '' } : { title: '' } }));
  const result = parseMp4(serializeMp4({ ...input, tracks: audio, chapters }));
  const track = result.tracks.find(track => track.handlerType === 'text')!;
  assert.equal(track.samples.length, 2);
  assert.deepEqual(track.samples.map(sample => Array.from(sample.data)), [[0, 0], [0, 0]]);
});

it('checks chapter sample memory, output, sample count and CPU budgets', () => {
  const base = parseMp4(createSyntheticMp4({ frameCount: 1, width: 16, height: 16 }));
  const doc = { ...base, tracks: [], chapters: input.chapters };
  for (const limits of [{ maxMemoryBytes: 1 }, { maxOutputBytes: 1 }, { maxSamplesPerTrack: 1 }]) {
    assert.throws(() => serializeMp4(doc, { limits }), /limit exceeded/i);
  }
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error('cancelled'); };
  assert.throws(() => serializeMp4(doc, { budget }), /cancelled/);
});

it('retains the UTF-8 prefix when a long title ends at a surrogate pair', () => {
  const title = 'a'.repeat(65534) + '😀';
  const chapter = { ...input.chapters![0]!, title };
  const result = parseMp4(serializeMp4({ ...input, tracks: audio, chapters: [chapter] }));
  const packet = result.tracks.find(track => track.handlerType === 'text')!.samples[0]!.data;
  assert.equal(new DataView(packet.buffer, packet.byteOffset).getUint16(0), 65535);
  assert.deepEqual(packet.subarray(2), new TextEncoder().encode(title).subarray(0, 65535));
});
