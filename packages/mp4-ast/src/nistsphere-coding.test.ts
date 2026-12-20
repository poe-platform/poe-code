import assert from "node:assert/strict";
import { it } from "node:test";
import { nistSphereAst } from "./containers/nistsphere.js";

for (const coding of ["pcm", "PCM", "PcM", undefined]) {
  for (const order of ["01", "10"]) for (const channels of [1, 2]) {
    it(`accepts NIST coding ${coding ?? "absent"}, byte order ${order}, channels=${channels}`, () => {
      const bytes = Buffer.alloc(1024 + 17 * channels * 2);
      bytes.write(`NIST_1A\n   1024\nchannel_count -i ${channels}\nsample_rate -i 16000\nsample_count -i 17\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\n${coding === undefined ? "" : `sample_coding -s3 ${coding}\n`}end_head\n`);
      const ast = nistSphereAst();
      const doc = ast.parse(bytes);
      assert.equal(doc.tracks[0]!.decodedAudio!.channelData.length, channels);
      const stream = ast.probe(bytes, { limits: { maxMemoryBytes: 2048 } }).streams[0]!;
      assert.equal(stream.codec_name, order === "01" ? "pcm_s16le" : "pcm_s16be");
      assert.equal(stream.sample_rate, "16000");
      assert.equal(stream.channels, channels);
      assert.equal(stream.duration_ts, 17);
      assert.equal(stream.bits_per_sample, 16);
    });
  }
}
