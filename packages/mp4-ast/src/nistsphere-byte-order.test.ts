import assert from "node:assert/strict";
import { it } from "node:test";
import { createMediaAstRegistry } from "./containers/adapters.js";
import { nistSphereAst } from "./containers/nistsphere.js";

function sphere(channels: number, order?: string) {
  const bytes = Buffer.alloc(1024 + 17 * channels * 2);
  bytes.fill(32, 0, 1024);
  const byteOrder = order === undefined ? "" : `sample_byte_format -s${order.length} ${order}\n`;
  bytes.write(`NIST_1A\n   1024\nchannel_count -i ${channels}\nsample_rate -i 16000\nsample_count -i 17\nsample_n_bytes -i 2\nsample_coding -s3 pcm\n${byteOrder}end_head\n`);
  for (let channel = 0; channel < channels; channel++) {
    if (order === "10") bytes.writeInt16BE(-12345 + channel, 1024 + channel * 2);
    else bytes.writeInt16LE(-12345 + channel, 1024 + channel * 2);
  }
  return bytes;
}

// Stream fields recorded with FFprobe 5.1.4 for 17-frame, 16 kHz SPHERE inputs.
for (const channels of [1, 2]) for (const order of [undefined, "01", "10"]) {
  it(`reads ${channels}-channel SPHERE PCM with byte order ${order ?? "omitted"}`, () => {
    const ast = nistSphereAst();
    const bytes = sphere(channels, order);
    const registry = createMediaAstRegistry([ast]);
    for (const format of [undefined, "nistsphere"]) {
      assert.equal(registry.detect(bytes, "/input", format), ast);
    }
    const stream = ast.probe(bytes).streams[0]!;
    assert.equal(stream.codec_name, order === "10" ? "pcm_s16be" : "pcm_s16le");
    assert.equal(stream.sample_rate, "16000");
    assert.equal(stream.channels, channels);
    assert.equal(stream.bits_per_sample, 16);
    assert.equal(stream.duration_ts, 17);
    const decoded = ast.parse(bytes).tracks[0]!.decodedAudio!;
    for (let channel = 0; channel < channels; channel++) {
      assert.equal(decoded.channelData[channel]![0], (-12345 + channel) / 32768);
    }
  });
}

for (const order of ["", "11", "0123"]) {
  it(`rejects explicit unsupported SPHERE byte order ${JSON.stringify(order)}`, () => {
    const ast = nistSphereAst();
    const bytes = sphere(1, order);
    assert.throws(() => ast.probe(bytes), /Unsupported NIST SPHERE audio encoding/);
    assert.throws(() => ast.parse(bytes), /Unsupported NIST SPHERE audio encoding/);
  });
}

it("keeps SPHERE resource limits when byte order is omitted", () => {
  const ast = nistSphereAst();
  const bytes = sphere(2);
  for (const limits of [
    { maxInputBytes: bytes.length - 1 }, { maxMemoryBytes: 2047 },
    { maxDurationSeconds: 0.001 }, { maxCpuMs: -1 }, { maxSamplesPerTrack: 0 }
  ]) assert.throws(() => ast.probe(bytes, { limits }), /Resource limit exceeded/);
  assert.equal(ast.probe(bytes, { limits: { maxMemoryBytes: 2048 } }).streams[0]!.duration_ts, 17);
});
