import assert from "node:assert/strict";
import { it } from "node:test";
import { ircamAst } from "./containers/ircam.js";

// FFmpeg n7.1 ircamdec.c: magic is read as a little-endian uint32.
for (const [signature, littleEndian] of [
  [0x0001a364, true], [0x64a30100, false],
  [0x64a30200, true], [0x64a30400, true], [0x0003a364, true],
  [0x64a30300, false], [0x0002a364, false]
] as const) for (const encoding of [2, 4]) for (const channels of [1, 2]) {
  it(`reads IRCAM magic ${signature.toString(16)}, encoding ${encoding}, channels ${channels}`, () => {
    const bytes = new Uint8Array(1024 + 17 * channels * encoding);
    const header = new DataView(bytes.buffer);
    header.setUint32(0, signature, true);
    header.setFloat32(4, 16000, littleEndian);
    header.setUint32(8, channels, littleEndian);
    header.setUint32(12, encoding, littleEndian);
    const ast = ircamAst();
    assert.equal(ast.detect(bytes, "/in.bin"), signature !== 0x64a30400);
    assert.equal(ast.detect(bytes, "/in.sf"), true);
    const stream = ast.probe(bytes, { decodeAudio: false }).streams[0]!;
    assert.equal(stream.codec_name, `pcm_${encoding === 2 ? "s16" : "f32"}${littleEndian ? "le" : "be"}`);
    assert.equal(stream.sample_rate, "16000");
    assert.equal(stream.channels, channels);
    assert.equal(stream.duration_ts, 17);
  });
}

it("does not detect short or unknown IRCAM signatures", () => {
  const ast = ircamAst();
  assert.equal(ast.detect(Uint8Array.of(0x64, 0xa3, 1), "/in.sf"), false);
  assert.equal(ast.detect(new Uint8Array(1024), "/in.sf"), false);
});
