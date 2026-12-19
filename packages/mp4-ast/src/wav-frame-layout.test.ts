import assert from "node:assert/strict";
import { it } from "node:test";
import { probeWavSource, probeWavStream, wavAst } from "./index.js";

const header = "52494646ffffffff57415645666d742028000000feff0600401f0000007701000c001000160010003f0000000100000000001000800000aa00389b716461746100000000";

for (const [mask, channels, layout] of [[3, 2, "stereo"], [63, 6, "5.1"], [0, 2, undefined]] as const) {
  it(`retains WAV frame layout for mask ${mask} without reading sample payloads`, async () => {
    const bytes = Buffer.concat([Buffer.from(header, "hex"), Buffer.alloc(4 * channels * 2)]);
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.writeUInt16LE(channels, 22);
    bytes.writeUInt32LE(48000, 24);
    bytes.writeUInt32LE(48000 * channels * 2, 28);
    bytes.writeUInt16LE(channels * 2, 32);
    bytes.writeUInt32LE(mask, 40);
    bytes.writeUInt32LE(bytes.length - 68, 64);
    const options = { showFrames: true };
    const results = [
      wavAst().probe(bytes, options),
      await probeWavSource({ size: bytes.length, async read(offset, length) {
        assert.ok(offset + length <= 68, "must not read PCM payload");
        return bytes.subarray(offset, offset + length);
      } }, options),
      await probeWavStream((async function* () {
        for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
      })(), options)
    ];
    for (const result of results) {
      const frames = [...result.frames!];
      assert.equal(frames.length, 1);
      assert.equal(frames[0]!.channels, channels);
      assert.equal(frames[0]!.channel_layout, layout);
      assert.equal(frames[0]!.nb_samples, 4);
      if (layout === undefined) assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(frames[0])), "channel_layout"), false);
    }
  });
}
