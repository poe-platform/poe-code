import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { MediaBudgetTracker, probeMp4, probeMp4Source, parseMp4Boxes, scanMp4CodecDescriptions, makeBox, concatBytes } from './index.js';

// Recorded FFprobe stream metadata; ICC stream side data has no frame profile size.
const cases = JSON.parse(readFileSync(new URL('./fixtures/icc/expected.json', import.meta.url), 'utf8')) as {
  name: string; expected: { streams: { side_data_list: Record<string, unknown>[] }[] };
}[];
for (const { name, expected } of cases) it(`reports ${name} ICC before display matrix through resident and bounded probes`, async () => {
  const bytes = readFileSync(new URL(`./fixtures/icc/${name}.mp4`, import.meta.url));
  assert.deepEqual(probeMp4(bytes).streams[0]!.side_data_list, expected.streams[0]!.side_data_list);
  const mdat = parseMp4Boxes(bytes).find(box => box.type === 'mdat')!;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16384, maxCpuMs: 1000 });
  const samples = new Set<number>();
  const probe = await probeMp4Source({ size: bytes.length, async read(offset, length) {
    assert.ok(length <= 16384);
    assert.ok(offset + length <= mdat.offset + mdat.headerSize || offset >= mdat.offset + mdat.size, 'must not read video payload');
    return bytes.subarray(offset, offset + Math.min(length, 3));
  } }, { budget, syncSamples: () => ({ add: n => { samples.add(n); }, has: n => samples.has(n) }) });
  for await (const stream of probe.streams) assert.deepEqual(stream.side_data_list, expected.streams[0]!.side_data_list);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  assert.equal(budget.getStats().decodedFrames, 0);
});

for (const [type, length, present] of [['prof', 65536, true], ['nclx', 11, false], ['xxxx', 11, false], ['prof', 3, false]] as const) {
  it(`bounds ${type} metadata reads for ${length} bytes`, async () => {
    const payload = Buffer.alloc(length);
    payload.write(type);
    const entry = makeBox('avc1', concatBytes([new Uint8Array(78), makeBox('colr', payload)]));
    const bytes = concatBytes([new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), entry]);
    const movie = makeBox('moov', makeBox('trak', makeBox('mdia', makeBox('minf', makeBox('stbl', makeBox('stsd', bytes))))));
    assert.deepEqual(probeMp4(movie).streams[0]!.side_data_list, present ? [{ side_data_type: 'ICC Profile' }] : undefined);
    let total = 0;
    for await (const codec of scanMp4CodecDescriptions({ size: bytes.length, async read(offset, size) {
      total += size;
      assert.ok(size <= 78);
      return bytes.subarray(offset, offset + size);
    } }, { payloadOffset: 0, payloadSize: bytes.length })) {
      assert.equal(Boolean(codec.mp4IccProfile), present);
    }
    assert.ok(total <= 113, 'profile bytes must not be retained or scanned');
  });
}
