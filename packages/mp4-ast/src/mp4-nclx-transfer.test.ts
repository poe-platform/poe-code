import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { probeMp4, probeMp4Source } from './index.js';

// Recorded FFprobe names for nclx transfer codes 4 and 5 (FFmpeg 7.0.2).
// This H.264 fixture has BT.709 primaries/matrix; only transfer and range vary.
const fixture = readFileSync(new URL('./fixtures/nclx-transfer.mp4', import.meta.url));
for (const reader of ['resident', 'source']) {
  for (const [transfer, name] of [[4, 'bt470m'], [5, 'bt470bg']] as const) {
    for (const fullRange of [false, true]) {
      it(`${reader} reports ${name} with ${fullRange ? 'full' : 'limited'} range`, async () => {
        const bytes = Buffer.from(fixture);
        const color = bytes.indexOf('nclx');
        assert.ok(color >= 0);
        bytes.writeUInt16BE(transfer, color + 6);
        bytes[color + 10] = fullRange ? 128 : 0;
        const probe = reader === 'resident' ? probeMp4(bytes) : await probeMp4Source({
          size: bytes.length,
          async read(start, length) {
            assert.ok(start >= 0 && start + length <= bytes.length);
            return bytes.subarray(start, start + Math.min(length, 31));
          }
        }, { syncSamples() { const keys = new Set<number>(); return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } }; } });
        const streams = [];
        for await (const stream of probe.streams) {
          streams.push({
            color_transfer: stream.color_transfer,
            color_primaries: stream.color_primaries,
            color_space: stream.color_space,
            color_range: stream.color_range,
            pix_fmt: stream.pix_fmt
          });
        }
        assert.deepEqual(streams, [{
          color_transfer: name,
          color_primaries: 'bt709',
          color_space: 'bt709',
          color_range: fullRange ? 'pc' : 'tv',
          pix_fmt: fullRange ? 'yuvj420p' : 'yuv420p'
        }]);
      });
    }
  }
}
