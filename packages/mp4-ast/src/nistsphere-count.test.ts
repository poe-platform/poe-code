import assert from "node:assert/strict";
import { it } from "node:test";
import { nistSphereAst, probeNistSphereMetadata } from "./containers/nistsphere.js";

// Recorded FFprobe 5.1.4 SPHERE cases: complete PCM16 payloads, no sample_count.
for (const frames of [17, 513, 1025, 2049]) for (const headerSize of [1024, 2048]) {
  for (const channels of [1, 2]) for (const order of ["01", "10"]) {
    it(`infers ${frames} frames, ${headerSize}-byte header, ${channels} channels, order ${order}`, () => {
      const bytes = Buffer.alloc(headerSize + frames * channels * 2);
      bytes.write(`NIST_1A\n${String(headerSize).padStart(7)}\nchannel_count -i ${channels}\nsample_rate -i 16000\nsample_n_bytes -i 2\nsample_byte_format -s2 ${order}\nsample_coding -s3 pcm\nend_head\n`);
      const ast = nistSphereAst();
      const doc = ast.parse(bytes);
      assert.equal(doc.duration, frames);
      assert.equal(doc.tracks[0]!.decodedAudio!.channelData[0]!.length, frames);
      const stream = ast.probe(bytes, { limits: { maxMemoryBytes: headerSize * 2 } }).streams[0]!;
      assert.equal(stream.codec_name, order === "01" ? "pcm_s16le" : "pcm_s16be");
      assert.equal(stream.sample_rate, "16000");
      assert.equal(stream.channels, channels);
      assert.equal(stream.duration_ts, frames);
      assert.equal(stream.bits_per_sample, 16);
      assert.throws(() => ast.probe(bytes, { limits: { maxDurationSeconds: (frames - 1) / 16000 } }), /Resource limit exceeded/);
    });
  }
}

for (const count of ["0", "9", "100", "-1", "invalid"]) {
  it(`preserves or rejects explicit sample_count ${count}`, () => {
    const bytes = Buffer.alloc(1024 + 34);
    bytes.write(`NIST_1A\n   1024\nchannel_count -i 1\nsample_rate -i 16000\nsample_n_bytes -i 2\nsample_byte_format -s2 01\nsample_count -i ${count}\nend_head\n`);
    if (count === "-1" || count === "invalid") {
      assert.throws(() => nistSphereAst().probe(bytes), /Invalid NIST SPHERE sample count/);
    } else {
      assert.equal(nistSphereAst().probe(bytes).streams[0]!.duration_ts, Number(count));
    }
  });
}

for (const count of [undefined, 0, 9, 100]) {
  it(`uses complete file size without reading samples, declared count ${count}`, async () => {
    const bytes = Buffer.alloc(2048 + 513 * 4);
    bytes.write(`NIST_1A\n   2048\nchannel_count -i 2\nsample_rate -i 16000\nsample_n_bytes -i 2\nsample_byte_format -s2 01\n${count === undefined ? "" : `sample_count -i ${count}\n`}end_head\n`);
    const source = { size: bytes.length, async read(offset: number, length: number) {
      assert.ok(offset + length <= 2048, "must not read sample data");
      return bytes.subarray(offset, offset + length);
    } };
    const result = await probeNistSphereMetadata(source, { limits: { maxMemoryBytes: 4096 } });
    assert.equal(result.streams[0]!.duration_ts, count ?? 513);
    const resident = nistSphereAst().probe(bytes);
    assert.deepEqual(result.format, resident.format);
    assert.equal(result.streams[0]!.bit_rate, resident.streams[0]!.bit_rate);
    for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxMemoryBytes: 4095 },
      { maxDurationSeconds: 0.0001 }, { maxSamplesPerTrack: 0 }, { maxCpuMs: -1 }]) {
      await assert.rejects(probeNistSphereMetadata(source, { limits }), /Resource limit exceeded/);
    }
  });
}
