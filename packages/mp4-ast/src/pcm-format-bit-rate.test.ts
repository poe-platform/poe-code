import assert from "node:assert/strict";
import { it } from "node:test";
import { ircamAst } from "./containers/ircam.js";
import { nistSphereAst, probeNistSphereMetadata } from "./containers/nistsphere.js";

// FFprobe 5.1.4 PCM16 results at 8000 Hz, including an exact division.
const rates = [
  [200, "455680", "583680"],
  [201, "454049", "582049"],
  [202, "452435", "580435"],
  [204, "449254", "577254"],
  [205, "447687", "575687"],
  [206, "446135", "574135"],
  [208, "443076", "571076"]
] as const;

for (const ast of [ircamAst(), nistSphereAst()]) {
  for (const channels of [1, 2] as const) {
    for (const [frames, mono, stereo] of rates) {
      it(`truncates ${ast.id} format bit rate for ${frames} PCM16 frames, ${channels} channels`, async () => {
        const bytes = Buffer.alloc(1024 + frames * channels * 2);
        if (ast.id === "ircam") {
          bytes.writeUInt32LE(0x0001a364, 0);
          bytes.writeFloatLE(8000, 4);
          bytes.writeUInt32LE(channels, 8);
          bytes.writeUInt32LE(2, 12);
        } else {
          bytes.write(`NIST_1A\n   1024\nsample_count -i ${frames}\nsample_rate -i 8000\nchannel_count -i ${channels}\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_coding -s3 pcm\nend_head\n`);
        }
        const probe = ast.probe(bytes, {
          limits: { maxInputBytes: bytes.length, maxMemoryBytes: 8388608, maxCpuMs: 1000 }
        });
        assert.equal(probe.format.bit_rate, channels === 1 ? mono : stereo);
        assert.equal(probe.format.duration, (frames / 8000).toFixed(6));
        assert.equal(probe.format.size, String(bytes.length));
        if (ast.id === "nistsphere") {
          const reads: [number, number][] = [];
          const metadata = await probeNistSphereMetadata({
            size: bytes.length,
            async read(offset, length) {
              reads.push([offset, length]);
              assert.ok(offset + length <= 1024, "must not read PCM samples");
              return bytes.subarray(offset, offset + length);
            }
          }, { limits: { maxInputBytes: bytes.length, maxMemoryBytes: 2048, maxCpuMs: 1000 } });
          assert.deepEqual(metadata.format, probe.format);
          assert.deepEqual(reads, [[0, 16], [0, 1024]]);
        }
        assert.equal(probe.streams[0]!.bit_rate, String(8000 * channels * 16));
      });
    }
  }
}
