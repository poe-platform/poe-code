import assert from "node:assert/strict";
import { it } from "node:test";
import { nistSphereAst } from "./containers/nistsphere.js";

for (const fields of [
  "sample_sig_bits -i 16\n",
  "sample_n_bytes -i 2\n",
  "sample_n_bytes -i 2\nsample_sig_bits -i 16\n",
  "sample_n_bytes -i 1\nsample_sig_bits -i 16\n"
]) for (const order of ["01", "10"]) for (const channels of [1, 2]) {
  it(`reads PCM16 sample width from ${JSON.stringify(fields)}, order=${order}, channels=${channels}`, () => {
    const bytes = Buffer.alloc(1024 + 17 * channels * 2);
    bytes.fill(32, 0, 1024);
    bytes.write(`NIST_1A\n   1024\nchannel_count -i ${channels}\nsample_rate -i 16000\nsample_count -i 17\n${fields}sample_byte_format -s2 ${order}\nsample_coding -s3 pcm\nend_head\n`);
    if (order === "01") bytes.writeInt16LE(-12345, 1024);
    else bytes.writeInt16BE(-12345, 1024);
    const ast = nistSphereAst();
    const stream = ast.probe(bytes, { limits: { maxMemoryBytes: 2048 } }).streams[0]!;
    assert.equal(stream.codec_name, order === "01" ? "pcm_s16le" : "pcm_s16be");
    assert.equal(stream.sample_rate, "16000");
    assert.equal(stream.channels, channels);
    assert.equal(stream.duration_ts, 17);
    assert.equal(stream.bits_per_sample, 16);
    const audio = ast.parse(bytes).tracks[0]!.decodedAudio!;
    assert.equal(audio.channelData.length, channels);
    assert.equal(audio.channelData[0]!.length, 17);
    assert.equal(audio.channelData[0]![0], -12345 / 32768);
    assert.throws(() => ast.probe(bytes, { limits: { maxMemoryBytes: 2047 } }), /Resource limit exceeded/);
  });
}

for (const fields of ["", "sample_sig_bits -i 8\n", "sample_n_bytes -i 2\nsample_sig_bits -i 24\n"]) {
  it(`rejects an unsupported declared sample width: ${JSON.stringify(fields)}`, () => {
    const bytes = Buffer.alloc(1058);
    bytes.write(`NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 16000\nsample_count -i 17\n${fields}sample_byte_format -s2 01\nend_head\n`);
    assert.throws(() => nistSphereAst().probe(bytes), /requires PCM16/);
  });
}
