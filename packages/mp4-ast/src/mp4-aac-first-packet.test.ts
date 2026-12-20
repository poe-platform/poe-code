import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { probeMp4, probeMp4Source, type MediaProbePacket } from './index.js';

// Recorded FFprobe 5.1.4 / FFmpeg 7.0.2 demux: the first fragment packet is
// buffered before AAC decoder initialization makes its duration known.
for (const route of ['buffer', 'source']) {
  test(`fragmented AAC leaves the first packet duration unknown: ${route}`, async () => {
    const bytes = readFileSync(new URL('./fixtures/fragmented-aac.mp4', import.meta.url));
    const options = { showPackets: true, decodeAudio: false, limits: {
      maxMemoryBytes: 8388608, maxInputBytes: bytes.length, maxOutputBytes: 65536, maxCpuMs: 1000
    } };
    const probe = route === 'buffer' ? probeMp4(bytes, options)
      : await probeMp4Source({ size: bytes.length, async read(offset, length) {
        return bytes.subarray(offset, offset + length);
      } }, options);
    const packets: MediaProbePacket[] = [];
    for await (const packet of probe.packets!) packets.push(packet);
    assert.deepEqual(packets.slice(0, 2).map(({ pts, dts, pos, size, duration, duration_time }) =>
      ({ pts, dts, pos, size, duration, duration_time })), [
      { pts: 0, dts: 0, pos: '944', size: '495', duration: undefined, duration_time: undefined },
      { pts: 1024, dts: 1024, pos: '1439', size: '334', duration: 1024, duration_time: '0.046440' }
    ]);
    assert.equal(packets.length, 12);
    assert.deepEqual(packets.map(packet => packet.pts), Array.from({ length: 12 }, (_, i) => i * 1024));
    assert.deepEqual(packets.slice(1).map(packet => packet.duration), [...Array(10).fill(1024), 785]);
    for await (const stream of probe.streams) assert.equal(stream.duration, '0.546440');
    assert.equal(probe.format.duration, '0.546440');
  });

  test(`sample-table AAC retains its first packet duration: ${route}`, async () => {
    const bytes = readFileSync(new URL('./fixtures/aac-copy.m4a', import.meta.url));
    const probe = route === 'buffer' ? probeMp4(bytes, { showPackets: true, decodeAudio: false })
      : await probeMp4Source({ size: bytes.length, async read(offset, length) {
        return bytes.subarray(offset, offset + length);
      } }, { showPackets: true });
    for await (const packet of probe.packets!) {
      assert.equal(packet.duration, 1024);
      assert.equal(packet.duration_time, '0.021333');
      break;
    }
  });
}
