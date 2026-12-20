import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MediaBudgetTracker, parseMp4Boxes, probeMp4, probeMp4Source, scanMp4CodecDescriptions, makeBox, makeFullBox, concatBytes } from './index.js';

const cases = JSON.parse(readFileSync(new URL('./fixtures/spherical/expected.json', import.meta.url), 'utf8')) as {
  name: string; expected: { streams: { side_data_list: Record<string, unknown>[] }[] };
}[];
for (const { name, expected } of cases) test(`MP4 ${name} spherical mapping matches recorded FFprobe fields`, async () => {
  const bytes = readFileSync(new URL(`./fixtures/spherical/${name}.mp4`, import.meta.url));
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

const cube = readFileSync(new URL('./fixtures/spherical/nonuniform-cube.mp4', import.meta.url));
for (const [name, tag, change, invalid] of [
  ['unsupported svhd version', 'svhd', (b: Buffer, p: number) => { b[p + 4] = 1; }, false],
  ['unsupported pose version', 'prhd', (b: Buffer, p: number) => { b[p + 4] = 1; }, false],
  ['unsupported projection version', 'cbmp', (b: Buffer, p: number) => { b[p + 4] = 1; }, false],
  ['unsupported cube layout', 'cbmp', (b: Buffer, p: number) => { b.writeUInt32BE(1, p + 8); }, false],
  ['missing projection header', 'prhd', (b: Buffer, p: number) => { b.write('free', p); }, false],
  ['truncated pose', 'prhd', (b: Buffer, p: number) => { b.writeUInt32BE(20, p - 4); }, true],
  ['projection outside parent', 'proj', (b: Buffer, p: number) => { b.writeUInt32BE(0xffffffff, p - 4); }, true],
  ['short cubemap', 'cbmp', (b: Buffer, p: number) => { b.writeUInt32BE(16, p - 4); }, true]
] as const) test(`handles ${name} consistently in resident and source descriptions`, async () => {
  const bytes = Buffer.from(cube);
  change(bytes, bytes.indexOf(tag));
  if (invalid) {
    assert.throws(() => probeMp4(bytes), /Invalid MP4/);
    await assert.rejects(async () => {
      const probe = await probeMp4Source({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } }, {
        syncSamples: () => { const keys = new Set<number>(); return { add(n) { keys.add(n); }, has: n => keys.has(n) }; }
      });
      for await (const stream of probe.streams) assert.ok(stream);
    }, /Invalid MP4/);
  } else {
    assert.equal(probeMp4(bytes).streams[0]!.side_data_list, undefined);
    const probe = await probeMp4Source({ size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); } }, {
      syncSamples: () => { const keys = new Set<number>(); return { add(n) { keys.add(n); }, has: n => keys.has(n) }; }
    });
    for await (const stream of probe.streams) assert.equal(stream.side_data_list, undefined);
  }
});

test('skips large spherical source strings and releases bounded reads on every exit', async () => {
  const pose = new Uint8Array(12), view = new DataView(pose.buffer);
  view.setInt32(0, 30.5 * 65536); view.setInt32(4, -15.75 * 65536); view.setInt32(8, 5.25 * 65536);
  const sv3d = makeBox('sv3d', concatBytes([
    makeFullBox('svhd', 0, 0, new Uint8Array(100000)),
    makeBox('proj', concatBytes([makeFullBox('prhd', 0, 0, pose), makeFullBox('equi', 0, 0, new Uint8Array(16))]))
  ]));
  const stsd = makeFullBox('stsd', 0, 0, concatBytes([new Uint8Array([0, 0, 0, 1]), makeBox('avc1', concatBytes([new Uint8Array(78), sv3d]))]));
  for (const mode of ['success', 'read error', 'cancel', 'memory', 'cpu']) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: mode === 'memory' ? 20 : 36 });
    const controller = new AbortController();
    let reads = 0, checks = 0;
    budget.checkCpu = () => { checks++; if (mode === 'cpu' && checks === 5) throw new Error('CPU exhausted'); };
    const rows = async () => {
      const descriptions = [];
      for await (const row of scanMp4CodecDescriptions({ size: stsd.length, async read(offset, length) {
        reads++;
        assert.ok(length <= 78);
        assert.ok(offset < 120 || offset >= 100118, 'skip source string');
        if (offset >= 100118 && mode === 'read error') throw new Error('read failed');
        if (offset >= 100118 && mode === 'cancel') controller.abort(new Error('cancelled'));
        return stsd.subarray(offset, offset + length);
      } }, { payloadOffset: 8, payloadSize: stsd.length - 8 }, { budget, signal: controller.signal })) descriptions.push(row);
      return descriptions;
    };
    if (mode === 'success') {
      const descriptions = await rows();
      assert.deepEqual(descriptions[0]!.mp4Spherical, {
        projection: 'equirectangular', yaw: 30.5 * 65536, pitch: -15.75 * 65536, roll: 5.25 * 65536,
        bounds: { top: 0, bottom: 0, left: 0, right: 0 }
      });
      assert.ok(reads < 15); assert.ok(checks >= 5);
    } else await assert.rejects(rows(), /read failed|cancelled|maxMemoryBytes|CPU exhausted/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.ok(budget.getStats().peakMemoryBytes <= 36);
  }
});
