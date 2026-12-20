import assert from "node:assert/strict";
import { it } from "node:test";
import { cafAst } from "./containers/caf.js";

// Native CAF: eight mono PCM16 samples, then a three-byte free chunk.
const tailfree = Buffer.from("636166660001000064657363000000000000002040bf4000000000006c70636d00000000000000020000000100000001000000106461746100000000000000140000000000650066006700680069006a006b006c667265650000000000000003616263", "hex");

for (const trailing of [false, true]) {
  it(`estimates CAF duration through EOF with trailing chunk ${trailing}`, () => {
    const bytes = tailfree.subarray(0, trailing ? 99 : 84);
    const ast = cafAst();
    const doc = ast.parse(bytes);
    assert.equal(doc.duration, trailing ? 16 : 8);
    assert.deepEqual(Array.from(doc.tracks[0]!.decodedAudio!.channelData[0]!),
      [101, 102, 103, 104, 105, 106, 107, 108].map(value => value / 32768));
    assert.deepEqual(ast.serialize(doc, { audioCodec: "copy" }).subarray(68), new Uint8Array(tailfree.subarray(68, 84)));
    const probe = ast.probe(bytes, { showPackets: true });
    assert.equal(probe.streams[0]!.duration_ts, trailing ? 16 : 8);
    assert.equal(probe.streams[0]!.nb_frames, "8");
    assert.deepEqual(probe.packets!.map(({ pts, duration, size }) => ({ pts, duration, size })),
      [{ pts: 0, duration: 8, size: "16" }]);
    const padded = Buffer.concat([Buffer.alloc(7), bytes]);
    assert.deepEqual(ast.probe(padded.subarray(7)), ast.probe(bytes));
  });
}

it("enforces the CAF estimated duration budget without decoding trailing chunks", () => {
  assert.throws(() => cafAst().probe(tailfree, { limits: { maxDurationSeconds: 0.0015 } }), /limit/i);
});

// FFprobe 5.1.4: trailing INFO affects estimated duration, not the LPCM rate.
for (const framesPerPacket of [2, 4, 8]) {
  for (const channels of [1, 2]) {
    for (const trailer of ["none", "info", "packet-table"]) {
      it(`preserves CAF nominal bitrate for ${framesPerPacket} frames/packet, ${channels} channels, ${trailer}`, () => {
        const header = Buffer.from(tailfree.subarray(0, 68));
        const packetBytes = framesPerPacket * channels * 2;
        header.writeUInt32BE(packetBytes, 36);
        header.writeUInt32BE(framesPerPacket, 40);
        header.writeUInt32BE(channels, 44);
        header.writeBigInt64BE(BigInt(4 + 24 * channels * 2), 56);
        const info = Buffer.from("696e666f0000000000000010000000017469746c65006d7573696300", "hex");
        const table = Buffer.from("70616b740000000000000018000000000000000000000000000000180000000000000000", "hex");
        table.writeBigInt64BE(BigInt(24 / framesPerPacket), 12);
        const bytes = Buffer.concat([header, Buffer.alloc(24 * channels * 2),
          ...(trailer === "none" ? [] : trailer === "info" ? [info] : [info, table])]);
        const duration = trailer === "info" ? channels === 1 ? 38 : 31 : 24;
        const ast = cafAst();
        const probe = ast.probe(bytes, { filename: "/in.caf", showPackets: true });
        const stream = probe.streams[0]!;
        assert.equal(stream.bit_rate, String(128000 * channels));
        assert.equal(stream.duration_ts, duration);
        assert.equal(stream.nb_frames, "24");
        assert.equal(stream.nb_read_packets, String(24 / framesPerPacket));
        assert.equal(probe.format.bit_rate, String(Math.trunc(bytes.length * 8 * 8000 / duration)));
        assert.deepEqual(probe.packets!.map(({ pos, size, pts, duration }) => ({ pos, size, pts, duration })),
          Array.from({ length: 24 / framesPerPacket }, (_, index) => ({
            pos: String(68 + index * packetBytes), size: String(packetBytes),
            pts: index * framesPerPacket, duration: framesPerPacket
          })));
        const track = ast.parse(bytes, { decodeAudio: false }).tracks[0]!;
        assert.equal(track.decodedAudio, undefined);
        assert.ok(track.samples.every(sample => sample.data.buffer === bytes.buffer));
      });
    }
  }
}
