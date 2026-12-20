import assert from "node:assert/strict";
import { it } from "node:test";
import { ircamAst } from "./containers/ircam.js";
import { nistSphereAst } from "./containers/nistsphere.js";

for (const format of ["ircam", "nistsphere"]) for (const channels of [1, 2]) {
  it(`${format} PCM16 preserves stream and file rates for ${channels} channels`, () => {
    const bytes = Buffer.alloc(1024 + 200 * channels * 2);
    if (format === "ircam") {
      bytes.writeUInt32LE(0x0001a364, 0);
      bytes.writeFloatLE(8000, 4);
      bytes.writeUInt32LE(channels, 8);
      bytes.writeUInt32LE(2, 12);
    } else {
      bytes.write(`NIST_1A\n   1024\nchannel_count -i ${channels}\nsample_rate -i 8000\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_coding -s3 pcm\nsample_count -i 200\nend_head\n`);
    }
    const ast = format === "ircam" ? ircamAst() : nistSphereAst();
    const file = ast.probe(bytes, { seekable: true });
    const pipe = ast.probe(bytes, { seekable: false });
    assert.equal(file.streams[0]!.bit_rate, String(128000 * channels));
    assert.equal(pipe.streams[0]!.bit_rate, file.streams[0]!.bit_rate);
    assert.equal(file.format!.bit_rate, channels === 1 ? "455680" : "583680");
    assert.equal(pipe.format!.bit_rate, format === "ircam" ? String(128000 * channels) : undefined);
  });
}
