import assert from "node:assert/strict";
import { it } from "node:test";
import { nistSphereAst } from "./containers/nistsphere.js";

for (const order of ["01", "10"]) {
  it(`preserves full NIST metadata keys and PCM ${order} when parsing`, () => {
    const name = "x".repeat(32);
    const bytes = Buffer.alloc(1224);
    bytes.fill(32, 0, 1024);
    bytes.write(`NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 8000\nsample_count -i 100\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\n${name} -s3 Kay\nend_head\n`);
    for (let i = 0; i < 100; i++) {
      if (order === "01") bytes.writeInt16LE(i - 50, 1024 + 2 * i);
      else bytes.writeInt16BE(i - 50, 1024 + 2 * i);
    }
    const ast = nistSphereAst();
    assert.deepEqual(ast.probe(bytes).format.tags, { ["x".repeat(31)]: "-s3" });
    const doc = ast.parse(bytes);
    assert.deepEqual(doc.metadata.custom, { [name]: "Kay" });
    assert.deepEqual(Array.from(doc.tracks[0]!.decodedAudio!.channelData[0]!),
      Array.from({ length: 100 }, (_, i) => (i - 50) / 32768));
  });
}
