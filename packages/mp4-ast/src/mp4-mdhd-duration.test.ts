import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createSyntheticMp4, parseMp4, parseMp4Boxes, probeMp4, probeMp4Source, serializeMp4 } from './index.js';

// FFprobe 7.0.2: three H.264 samples total 12000 ticks, but mdhd declares 750.
const fixture = readFileSync(new URL('./fixtures/mdhd-duration.mp4', import.meta.url));
const base = parseMp4(fixture);
const syncSamples = () => {
  const keys = new Set<number>();
  return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } };
};

for (const route of ['resident', 'source'] as const) {
  for (const declared of [750, 12000, 24000]) {
    for (const edited of [false, true]) {
      it(`${route} honors mdhd=${declared} with edits=${edited}`, async () => {
        const bytes = edited ? serializeMp4({ ...base, tracks: [{ ...base.tracks[0]!, editList: [
          { segmentDuration: 500, mediaTime: 800, mediaRateInteger: 1, mediaRateFraction: 0 }
        ] }] }) : Uint8Array.from(fixture);
        const moov = parseMp4Boxes(bytes).find(box => box.type === 'moov')!;
        const mdhd = moov.children!.find(box => box.type === 'trak')!.children!
          .find(box => box.type === 'mdia')!.children!.find(box => box.type === 'mdhd')!;
        new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(mdhd.offset + mdhd.headerSize + 16, declared);
        const parsed = parseMp4(bytes);
        assert.deepEqual(parsed.tracks[0]!.samples.map(sample => [sample.dts, sample.duration]), [[0, 800], [800, 8000], [8800, 3200]]);
        assert.equal(parsed.tracks[0]!.duration, edited ? 8000 : Math.min(declared, 12000));
        const probe = route === 'resident' ? probeMp4(bytes, { showPackets: true }) : await probeMp4Source({
          size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + Math.min(length, 17)); }
        }, { showPackets: true, syncSamples });
        for await (const stream of probe.streams) {
          assert.equal(stream.duration_ts, Math.min(declared, edited ? 8000 : 12000));
          assert.equal(stream.duration, (Math.min(declared, edited ? 8000 : 12000) / 16000).toFixed(6));
          assert.equal(stream.time_base, '1/16000');
          assert.equal(stream.start_pts, 0);
        }
        assert.equal(probe.format.duration, (Math.min(declared, edited ? 8000 : 12000) / 16000).toFixed(6));
        const packets = [];
        for await (const packet of probe.packets!) packets.push(packet.dts);
        assert.deepEqual(packets, edited ? [-800, 0, 8000] : [0, 800, 8800]);
      });
    }
  }
  it(`${route} derives duration from fragments when mdhd is zero`, async () => {
    const bytes = createSyntheticMp4({ width: 2, height: 2, fps: 4, frameCount: 3, fragmented: true });
    const probe = route === 'resident' ? probeMp4(bytes) : await probeMp4Source({
      size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); }
    }, { syncSamples });
    for await (const stream of probe.streams) assert.equal(stream.duration, '0.750000');
    assert.equal(probe.format.duration, '0.750000');
  });
}
