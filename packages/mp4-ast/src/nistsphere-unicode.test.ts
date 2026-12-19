import assert from "node:assert/strict";
import { it } from "node:test";
import { nistSphereAst } from "./containers/nistsphere.js";

for (const order of ["01", "10"]) {
  it(`reads NIST string byte lengths before UTF-8 decoding and preserves PCM ${order}`, () => {
    const bytes = Buffer.alloc(1224);
    bytes.fill(32, 0, 1024);
    bytes.write(`NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 8000\nsample_count -i 100\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\nspeaker -s5 René\nend_head\n`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < 100; i++) view.setInt16(1024 + i * 2, i - 50, order === "01");
    const ast = nistSphereAst();
    const doc = ast.parse(bytes);
    assert.deepEqual(doc.metadata.custom, { speaker: "René" });
    assert.deepEqual(ast.probe(bytes).format.tags, { speaker: "René" });
    assert.deepEqual(Array.from(doc.tracks[0]!.decodedAudio!.channelData[0]!),
      Array.from({ length: 100 }, (_, i) => (i - 50) / 32768));
    assert.equal(ast.probe(bytes).streams[0]!.codec_name, order === "01" ? "pcm_s16le" : "pcm_s16be");
    bytes.write("RenéX\nend_head\n", bytes.indexOf("René"));
    assert.deepEqual(ast.parse(bytes).metadata.custom, { speaker: "René" });
  });
}

it("rejects a NIST string length that extends past its field's bytes", () => {
  const bytes = Buffer.alloc(1224);
  bytes.fill(32, 0, 1024);
  bytes.write("NIST_1A\n   1024\nspeaker -s6 René\nend_head\n");
  for (const decodeAudio of [true, false]) {
    assert.throws(() => nistSphereAst().parse(bytes, { decodeAudio }), /Invalid NIST SPHERE string length/);
  }
  assert.throws(() => nistSphereAst().probe(bytes), /Invalid NIST SPHERE string length/);
});
