import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { MediaBudgetTracker, probeMp4, probeMp4MetadataSource, type MediaProbeResult } from './index.js';

// Native FFprobe 7.0.2 recordings, including absent and complete chapter-track controls.
const cases: { name: string; inputBase64: string; chapters: MediaProbeResult['chapters'] }[] = JSON.parse(
  gunzipSync(readFileSync(new URL('./fixtures/mp4-partial-chapters.json.gz', import.meta.url))).toString()
);

for (const { name, inputBase64, chapters } of cases) {
  const bytes = Buffer.from(inputBase64, 'base64');
  it(`retains Nero-only chapter IDs in the resident reader: ${name}`, () => {
    assert.deepEqual(probeMp4(bytes).chapters, chapters);
  });
  it(`retains Nero-only chapter IDs with bounded source reads: ${name}`, async () => {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 16384 });
    let readBytes = 0;
    const metadata = await probeMp4MetadataSource({
      size: bytes.length,
      async read(offset, length) {
        assert.ok(length <= 16384);
        const chunk = bytes.subarray(offset, offset + Math.min(length, 7));
        readBytes += chunk.length;
        assert.ok(readBytes < bytes.length, 'chapter discovery must not reread the full media');
        return chunk;
      }
    }, 0.8, { budget });
    const actual = [];
    for await (const chapter of metadata.chapters) actual.push(chapter);
    assert.deepEqual(actual, chapters);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

it('cancels before publishing the final Nero row already held by lookahead', async () => {
  const bytes = Buffer.from(cases.find(row => row.name === 'only-first')!.inputBase64, 'base64');
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16384 });
  const controller = new AbortController();
  const metadata = await probeMp4MetadataSource({
    size: bytes.length,
    async read(offset, length) { return bytes.subarray(offset, offset + length); }
  }, 0.8, { budget, signal: controller.signal });
  const iterator = metadata.chapters[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value.id, 0);
  assert.equal((await iterator.next()).value.id, 1);
  controller.abort(new Error('cancel Nero chapters'));
  await assert.rejects(iterator.next(), { message: 'cancel Nero chapters' });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const mode of ['cancel', 'read quota', 'return']) {
  it(`releases chapter working memory on ${mode} between QuickTime and Nero rows`, async () => {
    const bytes = Buffer.from(cases.find(row => row.name === 'only-first')!.inputBase64, 'base64');
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 16384 });
    const controller = new AbortController();
    let exhausted = false;
    const metadata = await probeMp4MetadataSource({
      size: bytes.length,
      async read(offset, length) {
        if (exhausted) throw new Error('read quota exhausted');
        return bytes.subarray(offset, offset + length);
      }
    }, 0.8, { budget, signal: controller.signal });
    const iterator = metadata.chapters[Symbol.asyncIterator]();
    assert.equal((await iterator.next()).value.id, 0);
    if (mode === 'return') await iterator.return!();
    else {
      if (mode === 'cancel') controller.abort(new Error('cancel chapters'));
      else exhausted = true;
      await assert.rejects(iterator.next(), { message: mode === 'cancel' ? 'cancel chapters' : 'read quota exhausted' });
    }
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}
