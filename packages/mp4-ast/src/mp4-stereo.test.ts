import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { MediaBudgetTracker, probeMp4, probeMp4Source, scanMp4CodecDescriptions, makeBox, concatBytes } from './index.js';
import { parseMp4Boxes } from './mp4.js';

// Recorded FFprobe 5.1.4 outputs: ordinary and movie-rotated AVC sample entries.
for (const name of ['nonuniform', 'movie-rotation']) {
  const original = readFileSync(new URL(`./fixtures/st3d-${name}.mp4`, import.meta.url));
  for (const [mode, type] of ['2D', 'top and bottom', 'side by side'].entries()) {
    it(`reports ${type} packing for ${name} through resident and bounded probes`, async () => {
      const bytes = Buffer.from(original);
      bytes[bytes.indexOf('st3d') + 8] = mode;
      const expected = [
        ...(name === 'movie-rotation' ? [{ side_data_type: 'Display Matrix',
          displaymatrix: '\n00000000:            0      -65536           0\n00000001:        65536           0           0\n00000002:            0           0  1073741824\n', rotation: 90 }] : []),
        { side_data_type: 'Stereo 3D', type, inverted: 0 }
      ];
      assert.deepEqual(probeMp4(bytes).streams[0]!.side_data_list, expected);
      const mdat = parseMp4Boxes(bytes).find(box => box.type === 'mdat')!;
      const budget = new MediaBudgetTracker({ maxMemoryBytes: 16384, maxCpuMs: 1000 });
      const source = await probeMp4Source({ size: bytes.length, async read(offset, length) {
        assert.ok(length <= 16384);
        assert.ok(offset + length <= mdat.offset + mdat.headerSize || offset >= mdat.offset + mdat.size, 'must not read video payload');
        return bytes.subarray(offset, offset + Math.min(length, 3));
      } }, { budget, syncSamples: () => {
        const samples = new Set<number>();
        return { add(sample: number) { samples.add(sample); }, has(sample: number) { return samples.has(sample); } };
      } });
      const streams = [];
      for await (const stream of source.streams) streams.push(stream);
      assert.deepEqual(streams[0]!.side_data_list, expected);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
      assert.equal(budget.getStats().decodedFrames, 0);
    });
  }
}

for (const [name, payload, expected] of [
  ['unknown mode', new Uint8Array([0, 0, 0, 0, 3]), undefined],
  ['unknown version', new Uint8Array([1, 0, 0, 0, 2]), undefined],
  ['truncated', new Uint8Array([0, 0, 0, 0]), undefined],
  ['flags', new Uint8Array([0, 1, 2, 3, 2]), 'side by side'],
  ['padded', new Uint8Array(65536), '2D']
] as const) {
  it(`handles ${name} st3d with only a five-byte metadata read`, async () => {
    const entry = makeBox('avc1', concatBytes([new Uint8Array(78), makeBox('st3d', payload)]));
    const bytes = concatBytes([new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), entry]);
    const movie = makeBox('moov', makeBox('trak', makeBox('mdia', makeBox('minf', makeBox('stbl', makeBox('stsd', bytes))))));
    assert.deepEqual(probeMp4(movie).streams[0]!.side_data_list,
      expected ? [{ side_data_type: 'Stereo 3D', type: expected, inverted: 0 }] : undefined);
    let total = 0;
    for await (const codec of scanMp4CodecDescriptions({ size: bytes.length, async read(offset, length) {
      total += length;
      assert.ok(length <= 78);
      return bytes.subarray(offset, offset + length);
    } }, { payloadOffset: 0, payloadSize: bytes.length })) {
      assert.equal(codec.mp4StereoMode, expected ? payload[4] : undefined);
    }
    assert.ok(total <= 107);
  });
}
