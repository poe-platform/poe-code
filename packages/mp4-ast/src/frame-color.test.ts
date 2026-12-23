import assert from 'node:assert/strict';
import { it } from 'node:test';
import { createSyntheticMp4, probeMp4, scanMp4Frames } from './index.js';
import { y4mAst } from './containers/adapters.js';
import fixtures from './fixtures/frame-color.json' with { type: 'json' };

// Independently generated 8x6, two-frame H.264 files and FFprobe 7.0.2 results.
// The swap/range variants change container tags without changing the codec SPS.
for (const reader of ['resident', 'source']) {
  for (const { name, inputBase64, frames: expected } of fixtures) {
    it(`reports decoded ${name} frame color through the ${reader} reader`, async () => {
      const bytes = Buffer.from(inputBase64, 'base64');
      const frames = reader === 'resident' ? probeMp4(bytes, { showFrames: true }).frames! : scanMp4Frames({
        size: bytes.length,
        async read(offset, length) {
          assert.ok(length <= 16384);
          return bytes.subarray(offset, offset + Math.min(length, 31));
        }
      }, { syncSamples() {
        const keys = new Set<number>();
        return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } };
      } });
      const actual = [];
      for await (const frame of frames) actual.push(Object.fromEntries(Object.entries(frame)
        .filter(([key]) => Object.keys(expected[0]!).includes(key))));
      assert.deepEqual(actual, expected);
    });
  }
  it(`omits unspecified frame color and audio color through the ${reader} reader`, async () => {
    const bytes = createSyntheticMp4({ frameCount: 2, includeAudio: true });
    const frames = reader === 'resident' ? probeMp4(bytes, { showFrames: true }).frames! : scanMp4Frames({
      size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); }
    }, { syncSamples() {
      const keys = new Set<number>();
      return { add(n: number) { keys.add(n); }, has(n: number) { return keys.has(n); } };
    } });
    for await (const frame of frames) {
      assert.deepEqual(Object.fromEntries(Object.entries(frame).filter(([key, value]) =>
        (key.startsWith('color_') || frame.media_type === 'audio' && key === 'chroma_location') && value !== undefined)), {});
    }
  });
}

for (const [chroma, location] of [['420mpeg2', 'left'], ['420jpeg', 'center']] as const) {
  for (const range of ['LIMITED', 'FULL', undefined]) {
    it(`reports Y4M ${chroma} ${range} frame color`, () => {
      const bytes = Buffer.concat([Buffer.from(`YUV4MPEG2 W8 H6 F4:1 Ip A1:1 C${chroma}${range ? ` XCOLORRANGE=${range}` : ''}\n`),
        ...[0, 1].flatMap(() => [Buffer.from('FRAME\n'), Buffer.alloc(72, 128)])]);
      const frames = y4mAst().probe(bytes, { showFrames: true }).frames!;
      assert.equal(frames.length, 2);
      for (const frame of frames) assert.deepEqual(Object.fromEntries(Object.entries(frame)
        .filter(([key, value]) => (key.startsWith('color_') || key === 'chroma_location') && value !== undefined)), {
        chroma_location: location, ...(range ? { color_range: range === 'FULL' ? 'pc' : 'tv' } : {})
      });
    });
  }
}
