import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { MediaBudgetTracker, parseMp4, probeMp4, probeMp4Source } from './index.js';

for (const reader of ['resident', 'source']) {
  for (const fixture of ['nonuniform', 'h264-tff', 'h264-bff']) {
    for (const filler of [false, true]) {
      it(`${reader} reports SEI only on its ${fixture} frame (filler=${filler})`, async () => {
        const bytes = readFileSync(new URL(`./fixtures/${fixture}.mp4`, import.meta.url));
        const sample = parseMp4(bytes, { decodeFrames: false, decodeAudio: false }).tracks[0]!.samples[0]!;
        assert.equal(sample.data[4]! & 31, 6);
        if (filler) bytes[sample.offset! + 4] = 12;
        const budget = new MediaBudgetTracker({ maxInputBytes: bytes.length, maxMemoryBytes: 65536, maxFrames: 0 });
        const options = { budget, showFrames: true, showPackets: true };
        const probe = reader === 'resident' ? probeMp4(bytes, options) : await probeMp4Source({
          size: bytes.length,
          async read(offset, length) {
            assert.ok(length <= 16384);
            return bytes.subarray(offset, offset + Math.min(length, 7));
          }
        }, { ...options, syncSamples: () => {
          const samples = new Set<number>();
          return { add(n: number) { samples.add(n); }, has(n: number) { return samples.has(n); } };
        } });
        const frames = [];
        for await (const frame of probe.frames!) frames.push(frame);
        assert.equal(frames.length, fixture === 'nonuniform' ? 5 : 2);
        assert.deepEqual(frames.map(frame => frame.side_data_list), frames.map((_, i) =>
          i === 0 && !filler ? [{ side_data_type: 'H.26[45] User Data Unregistered SEI message' }] : undefined));
        for await (const packet of probe.packets!) assert.equal(packet.side_data_list, undefined);
        for await (const stream of probe.streams) assert.equal(stream.side_data_list, undefined);
        assert.equal(budget.getStats().decodedFrames, 0);
        if (reader === 'source') assert.equal(budget.getStats().currentMemoryBytes, 0);
      });
    }
  }
}
