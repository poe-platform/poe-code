import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MediaBudgetTracker, parseMp4Boxes, probeMp4, probeMp4Source, scanMp4CodecDescriptions } from './index.js';

const cases = JSON.parse(readFileSync(new URL('./fixtures/mdcv/expected.json', import.meta.url), 'utf8')) as {
  name: string; expected: { streams: { side_data_list: Record<string, unknown>[] }[] };
}[];
for (const { name, expected } of cases) test(`MP4 ${name} HDR stream metadata matches recorded FFprobe`, async () => {
  const bytes = readFileSync(new URL(`./fixtures/mdcv/${name}.mp4`, import.meta.url));
  assert.deepEqual(probeMp4(bytes).streams[0]!.side_data_list, expected.streams[0]!.side_data_list);
  const mdat = parseMp4Boxes(bytes).find(box => box.type === 'mdat')!;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 16384 });
  const sync = new Set<number>();
  const probe = await probeMp4Source({ size: bytes.length, async read(offset, length) {
    assert.ok(length <= 16384);
    assert.ok(offset + length <= mdat.offset + mdat.headerSize || offset >= mdat.offset + mdat.size, 'must not read video payload');
    return bytes.subarray(offset, offset + Math.min(length, 7));
  } }, { budget, syncSamples: () => ({ add: n => { sync.add(n); }, has: n => sync.has(n) }) });
  for await (const stream of probe.streams) assert.deepEqual(stream.side_data_list, expected.streams[0]!.side_data_list);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const [box, length] of [['mdcv', 23], ['clli', 3]] as const) test(`rejects truncated ${box} metadata`, async () => {
  const bytes = readFileSync(new URL('./fixtures/mdcv/nonuniform-both.mp4', import.meta.url));
  bytes.writeUInt32BE(8 + length, bytes.indexOf(box) - 4);
  assert.throws(() => probeMp4(bytes), /Invalid MP4/);
  const budget = new MediaBudgetTracker();
  const sync = new Set<number>();
  await assert.rejects(async () => {
    const probe = await probeMp4Source({ size: bytes.length, async read(offset, size) {
      return bytes.subarray(offset, offset + size);
    } }, { budget, syncSamples: () => ({ add: n => { sync.add(n); }, has: n => sync.has(n) }) });
    for await (const stream of probe.streams) assert.fail(`Unexpected stream ${stream.index}`);
  }, /Invalid MP4/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const limit of [24, 23]) test(`bounds padded mdcv reads and accounts its ${limit}-byte memory budget`, async () => {
  const movie = readFileSync(new URL('./fixtures/mdcv/nonuniform-master.mp4', import.meta.url));
  const start = movie.indexOf('stsd') - 4, size = movie.readUInt32BE(start), padding = 65536;
  const bytes = Buffer.concat([movie.subarray(start, start + size), Buffer.alloc(padding)]);
  bytes.writeUInt32BE(size + padding, 0);
  bytes.writeUInt32BE(bytes.readUInt32BE(16) + padding, 16);
  const mastering = bytes.indexOf('mdcv');
  bytes.writeUInt32BE(32 + padding, mastering - 4);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: limit });
  const scan = async () => {
    for await (const description of scanMp4CodecDescriptions({ size: bytes.length, async read(offset, length) {
      assert.ok(length <= 78);
      assert.ok(offset + length <= mastering + 4 + 24, 'must skip opaque trailing metadata');
      return bytes.subarray(offset, offset + length);
    } }, { payloadOffset: 8, payloadSize: bytes.length - 8 }, { budget })) {
      assert.equal(description.mp4MasteringDisplay?.redX, 34000);
    }
  };
  if (limit < 24) await assert.rejects(scan, /maxMemoryBytes/);
  else await scan();
  assert.equal(budget.getStats().peakMemoryBytes, 24);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

test('CPU failure before reading mdcv preserves caller-owned memory accounting', async () => {
  const bytes = readFileSync(new URL('./fixtures/mdcv/nonuniform-master.mp4', import.meta.url));
  const stsd = bytes.indexOf('stsd'), mastering = bytes.indexOf('mdcv');
  const budget = new MediaBudgetTracker();
  budget.allocateMemory(100);
  let metadataHeaderRead = false;
  budget.checkCpu = () => { if (metadataHeaderRead) throw new Error('CPU exhausted'); };
  await assert.rejects(async () => {
    for await (const description of scanMp4CodecDescriptions({ size: bytes.length, async read(offset, length) {
      if (offset === mastering - 4) metadataHeaderRead = true;
      return bytes.subarray(offset, offset + length);
    } }, { payloadOffset: stsd + 4, payloadSize: bytes.readUInt32BE(stsd - 4) - 8 }, { budget })) {
      assert.fail(`Unexpected description ${description.codecName}`);
    }
  }, /CPU exhausted/);
  assert.equal(budget.getStats().currentMemoryBytes, 100);
});
