import assert from 'node:assert/strict';
import { it } from 'node:test';
import { MediaBudgetTracker, probeMp4, probeMp4Source, scanMp4Frames } from './index.js';
import fixture from './fixtures/mp4-pasp.json' with { type: 'json' };

// Recorded FFprobe 5.1.4 output; MOV reduces pasp with av_reduce(..., 32767).
for (const reader of ['resident', 'source']) {
  for (const { spacing, expected } of fixture.cases) {
    it(`reduces MP4 pasp ${spacing.join(':')} for ${reader} streams and frames`, async () => {
      const bytes = Buffer.from(fixture.inputBase64, 'base64');
      const offset = bytes.indexOf('pasp');
      spacing.forEach((value, index) => bytes.writeUInt32BE(value, offset + 4 + index * 4));
      const budget = new MediaBudgetTracker({ maxInputBytes: bytes.length, maxMemoryBytes: 16384 });
      const source = {
        size: bytes.length,
        async read(offset: number, length: number) {
          assert.ok(length <= 16384);
          return bytes.subarray(offset, offset + Math.min(length, 7));
        }
      };
      const options = { budget, syncSamples() {
        const keys = new Set<number>();
        return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } };
      } };
      const resident = reader === 'resident' ? probeMp4(bytes, { showFrames: true, budget }) : undefined;
      const probe = resident ?? await probeMp4Source(source, options);
      const streams = [];
      for await (const { width, height, sample_aspect_ratio, display_aspect_ratio } of probe.streams)
        streams.push({ width, height, sample_aspect_ratio, display_aspect_ratio });
      assert.deepEqual(streams, [expected]);
      const frames = [];
      for await (const { width, height, sample_aspect_ratio } of resident?.frames ?? scanMp4Frames(source, options))
        frames.push({ width, height, sample_aspect_ratio });
      const frame = { width: expected.width, height: expected.height, sample_aspect_ratio: expected.sample_aspect_ratio };
      assert.deepEqual(frames, Array.from({ length: 5 }, () => frame));
      assert.equal(budget.getStats().decodedFrames, 0);
      // The resident result retains the input and frame zero's unregistered SEI row.
      assert.equal(budget.getStats().currentMemoryBytes, reader === 'resident' ? bytes.length + 64 : 0);
    });
  }
}
