import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createSyntheticMp4, parseMp4, probeMp4, probeMp4Source, serializeMp4 } from './index.js';

// FFprobe 7.0.2: RGB24 MOV, 4 fps, media clock 16384, movie clock 1000.
// Stream duration is capped by the original media duration, including when an
// empty edit precedes a trim. The presentation and packet intervals differ.
const base = parseMp4(readFileSync(new URL('./fixtures/mov-edit-duration.mov', import.meta.url)));
const syncSamples = () => {
  const keys = new Set<number>();
  return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } };
};

for (const reader of ['resident', 'source']) {
  for (const count of [3, 8]) {
    for (const [name, gap, trim] of [
      ['plain', 0, 0], ['gap', 500, 0], ['trim', 0, 4096], ['gap-trim', 500, 4096]
    ] as const) {
      it(`${reader} MOV stream duration: ${count} frames, ${name}`, async () => {
        const track = base.tracks[0]!;
        const samples = Array.from({ length: count }, (_, i) => ({
          ...track.samples[i % track.samples.length]!, dts: i * 4096, pts: i * 4096
        }));
        const mediaTicks = count * 4096;
        const segmentDuration = (mediaTicks - trim) * base.timescale / track.timescale;
        const editList = [
          ...(gap ? [{ segmentDuration: gap, mediaTime: -1, mediaRateInteger: 1, mediaRateFraction: 0 }] : []),
          { segmentDuration, mediaTime: trim, mediaRateInteger: 1, mediaRateFraction: 0 }
        ];
        const bytes = serializeMp4({ ...base, tracks: [{ ...track, samples, editList }] });
        const parsed = parseMp4(bytes);
        assert.equal(parsed.tracks[0]!.duration, (gap + segmentDuration) * track.timescale / base.timescale);
        const options = { showPackets: true, showFrames: true };
        const probe = reader === 'resident' ? probeMp4(bytes, options) : await probeMp4Source({
          size: bytes.length,
          async read(offset, length) { return bytes.subarray(offset, offset + length); }
        }, { ...options, syncSamples });
        const streams = [];
        for await (const stream of probe.streams) streams.push(stream);
        assert.equal(streams.length, 1);
        const stream = streams[0]!;
        assert.equal(stream.time_base, '1/16384');
        assert.equal(stream.start_pts, gap ? 8192 : 0);
        assert.equal(stream.start_time, gap ? '0.500000' : '0.000000');
        const expected = trim && !gap ? mediaTicks - trim : mediaTicks;
        assert.equal(stream.duration_ts, expected);
        assert.equal(stream.duration, (expected / track.timescale).toFixed(6));
        assert.equal(stream.nb_frames, String(count));
        // Retain the presentation interval, and do not extend the visible frames
        // to fill the independently reported stream duration.
        assert.equal(probe.format.duration, (segmentDuration / base.timescale).toFixed(6));
        const frames = [];
        for await (const frame of probe.frames!) frames.push(frame);
        assert.deepEqual(frames.map(frame => frame.pts), Array.from({ length: count - (trim ? 1 : 0) },
          (_, i) => (gap ? 8192 : 0) + i * 4096));
      });
    }
  }
}

for (const reader of ['resident', 'source']) {
  for (const delayed of [false, true]) {
    it(`${reader} caps rounded AAC edit durations at the media duration: delayed=${delayed}`, async () => {
      // Recorded FFprobe 7.0.2 values for 48 kHz AAC: 47 full packets and
      // one 896-tick packet. The delayed movie edit rounds up to 49056 ticks.
      const doc = parseMp4(createSyntheticMp4({ frameCount: 1, includeAudio: true, sampleRate: 48000 }));
      const track = doc.tracks.find(track => track.type === 'audio')!;
      const samples = Array.from({ length: 48 }, (_, i) => ({
        ...track.samples[0]!, dts: i * 1024, pts: i * 1024, cts: 0, duration: i === 47 ? 896 : 1024
      }));
      const editList = delayed ? [
        { segmentDuration: 478, mediaTime: -1, mediaRateInteger: 1, mediaRateFraction: 0 },
        { segmentDuration: 1022, mediaTime: 0, mediaRateInteger: 1, mediaRateFraction: 0 }
      ] : [{ segmentDuration: 1000, mediaTime: 1024, mediaRateInteger: 1, mediaRateFraction: 0 }];
      const bytes = serializeMp4({ ...doc, timescale: 1000, tracks: [{ ...track, timescale: 48000, samples, editList }] });
      const probe = reader === 'resident' ? probeMp4(bytes) : await probeMp4Source({
        size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); }
      }, { syncSamples });
      for await (const stream of probe.streams) {
        assert.equal(stream.time_base, '1/48000');
        assert.equal(stream.start_pts, delayed ? 22944 : 0);
        assert.equal(stream.duration_ts, delayed ? 49024 : 48000);
        assert.equal(stream.duration, delayed ? '1.021333' : '1.000000');
        assert.equal(stream.nb_frames, '48');
      }
    });
  }
}
