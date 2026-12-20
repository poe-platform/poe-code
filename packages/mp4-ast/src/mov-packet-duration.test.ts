import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { createSyntheticMp4, parseMp4, probeMp4, probeMp4Source, serializeMp4 } from './index.js';

// FFprobe 7.0.2 recordings: raw MOV at 7/2 fps has a 14336 Hz clock;
// a 700/7000 s empty edit moves the last packet by 1434 ticks. All-intra
// H.264 at 3 fps uses 12288 Hz and a 1/4 s gap moves it by 3072 ticks.
const raw = parseMp4(readFileSync(new URL('./fixtures/mov-edit-duration.mov', import.meta.url)));
const h264 = parseMp4(createSyntheticMp4({ frameCount: 1 }));
for (const [codec, base, timescale, gap] of [
  ['rawvideo', raw, 14336, 700], ['h264', h264, 12288, 1750]
] as const) for (const count of [7, 14]) for (const edit of ['none', 'plain', 'gap', 'trim', 'gap-trim', 'late'] as const) {
  if (codec === 'h264' && edit.endsWith('trim')) continue;
  const track = base.tracks[0]!;
  const trim = edit.endsWith('trim') ? 2048 : 0;
  const delay = edit.startsWith('gap') ? gap : edit === 'late' ? 7000 : 0;
  const samples = Array.from({ length: count }, (_, i) => ({
    ...track.samples[0]!, pts: i * 4096, dts: i * 4096, cts: 0, duration: 4096
  }));
  const movieScale = timescale * 7000;
  const editList = edit === 'none' ? [] : [
    ...(delay ? [{ segmentDuration: delay * timescale, mediaTime: -1, mediaRateInteger: 1, mediaRateFraction: 0 }] : []),
    { segmentDuration: (count * 4096 - trim) * 7000, mediaTime: trim, mediaRateInteger: 1, mediaRateFraction: 0 }
  ];
  const bytes = serializeMp4({ ...base, timescale: movieScale, tracks: [{ ...track, timescale, samples, editList }] });
  for (const route of ['resident', 'source'] as const) it(`MOV packet duration: ${codec}, ${count}, ${edit}, ${route}`, async () => {
    const parsed = parseMp4(bytes);
    assert.deepEqual(parsed.tracks[0]!.samples.map(sample => sample.duration), samples.map(sample => sample.duration));
    const options = { showPackets: true, showFrames: true, syncSamples() {
      const keys = new Set<number>();
      return { add(index: number) { keys.add(index); }, has(index: number) { return keys.has(index); } };
    } };
    const probe = route === 'resident' ? probeMp4(bytes, options) : await probeMp4Source({
      size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + Math.min(length, 17)); }
    }, options);
    const packets = [];
    for await (const packet of probe.packets!) packets.push(packet);
    assert.equal(packets.length, count);
    assert.deepEqual(packets.slice(0, -1).map(packet => packet.duration), Array(count - 1).fill(4096));
    const last = packets.at(-1)!;
    const expected = edit === 'gap' ? codec === 'rawvideo' ? 2662 : 1024
      : edit.endsWith('trim') && codec === 'rawvideo' ? 6144 : 4096;
    assert.equal(last.duration, expected);
    assert.equal(last.duration_time, (expected / timescale).toFixed(6));
    if (edit === 'gap') {
      for await (const stream of probe.streams) {
        assert.equal(stream.duration_ts, count * 4096);
        assert.equal(stream.start_pts, codec === 'rawvideo' ? 1434 : 3072);
      }
      for await (const frame of probe.frames!) assert.equal(frame.duration, 4096);
    }
  });
}
