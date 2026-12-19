import assert from "node:assert/strict";
import { it } from "node:test";
import { auAst } from "./containers/au.js";

// AU 7262 metadata recorded with FFmpeg n7.0.2; numeric tags use aligned codewords.
for (const [encoding, bits, codec, tag] of [
  [0x37323632, 2, "adpcm_g726le", "2627"],
  [23, 4, "adpcm_g726le", "[23][0][0][0]"],
  [24, 4, "adpcm_g722", "[24][0][0][0]"],
  [25, 3, "adpcm_g726le", "[25][0][0][0]"],
  [26, 5, "adpcm_g726le", "[26][0][0][0]"]
] as const) {
  it(`probes AU tag ${encoding} without allocating decoded audio`, () => {
    const size = bits === 2 ? 8 : 15;
    const bytes = Buffer.alloc(24 + size);
    [0x2e736e64, 24, size, encoding, 8000, 1].forEach((value, index) => bytes.writeUInt32BE(value, index * 4));
    const limits = { maxMemoryBytes: 0 };
    const ast = auAst();
    const track = ast.parse(bytes, { decodeAudio: false, limits }).tracks[0]!;
    assert.equal(track.decodedAudio, undefined);
    assert.equal(track.samples[0]!.data.buffer, bytes.buffer);
    const probe = ast.probe(bytes, { showPackets: true, limits });
    const stream = probe.streams[0]!;
    assert.equal(stream.codec_name, codec);
    assert.equal(stream.codec_tag, `0x${encoding.toString(16).padStart(4, "0")}`);
    assert.equal(stream.codec_tag_string, tag);
    assert.equal(stream.bit_rate, String(8000 * bits));
    assert.equal(stream.duration_ts, size * 8 / bits);
    assert.deepEqual(probe.packets!.map(({ pos, size, duration }) => ({ pos, size, duration })),
      [{ pos: "24", size: String(size), duration: size * 8 / bits }]);
  });
}
