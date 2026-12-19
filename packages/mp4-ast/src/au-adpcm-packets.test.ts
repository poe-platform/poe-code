import assert from "node:assert/strict";
import { it } from "node:test";
import { auAst } from "./containers/au.js";

// FFprobe N-66595-gc2b38619c0 and @ffmpeg/core 0.12.10 packet boundaries.
for (const [encoding, blockBytes, blockFrames] of [[23, 4, 8], [24, 1, 2], [25, 3, 8], [26, 5, 8]] as const) {
  for (const blocks of [0, 320, 321, 641]) {
    it(`splits AU encoding ${encoding} with ${blocks} blocks into bounded packet views`, () => {
      const length = blocks * blockBytes;
      const bytes = Buffer.alloc(24 + length + 16).subarray(8, 32 + length);
      [0x2e736e64, 24, length, encoding, 8000, 1].forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
      const count = Math.ceil(blocks / 320);
      const ast = auAst();
      const doc = ast.parse(bytes, { decodeAudio: false, limits: { maxMemoryBytes: 0, maxSamplesPerTrack: count } });
      const samples = doc.tracks[0]!.samples;
      assert.deepEqual(samples.map(({ size, offset, pts, dts, duration }) => ({ size, offset, pts, dts, duration })),
        Array.from({ length: count }, (_, index) => ({
          size: Math.min(320, blocks - index * 320) * blockBytes,
          offset: 24 + index * 320 * blockBytes,
          pts: index * 320 * blockFrames, dts: index * 320 * blockFrames,
          duration: Math.min(320, blocks - index * 320) * blockFrames
        })));
      assert.equal(doc.duration, blocks * blockFrames);
      assert.equal(doc.tracks[0]!.duration, doc.duration);
      assert.equal(doc.durationSeconds, doc.duration / 8000);
      assert.deepEqual(Buffer.concat(samples.map(sample => sample.data)), bytes.subarray(24));
      for (const sample of samples) {
        assert.equal(sample.data.buffer, bytes.buffer);
        assert.equal(sample.data.byteOffset, bytes.byteOffset + sample.offset!);
      }
      if (count > 0) {
        assert.throws(() => ast.parse(bytes, { decodeAudio: false, limits: { maxSamplesPerTrack: count - 1 } }), /maxSamplesPerTrack/);
      }
    });
  }
}

for (const declared of [0, 3, 3000, 0xffffffff]) {
  it(`preserves AU declared duration ${declared} independently of packet boundaries`, () => {
    const bytes = Buffer.alloc(24 + 963);
    [0x2e736e64, 24, declared, 25, 8000, 1].forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
    const doc = auAst().parse(bytes, { decodeAudio: false });
    assert.deepEqual(doc.tracks[0]!.samples.map(sample => sample.size), [960, 3]);
    assert.equal(doc.duration, declared === 0xffffffff ? 2568 : declared * 8 / 3);
    assert.equal(doc.tracks[0]!.duration, doc.duration);
  });
}
