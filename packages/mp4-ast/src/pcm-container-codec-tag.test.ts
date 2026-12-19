import assert from "node:assert/strict";
import { it } from "node:test";
import { allMediaAsts } from "./containers/adapters.js";

const asts = allMediaAsts();

// FFmpeg n7.0.2 ircamdec.c, nistspheredec.c and voc_packet.c select
// the PCM codec without setting codec_tag. AU and CAF retain native tags.
function check(name: string, format: string, header: Buffer, codec: string, bits: number,
  channels: number, littleEndian = false, tag = "0x0000", tagString = "[0][0][0][0]") {
  it(`preserves the native codec tag and PCM payload for ${name}`, () => {
    const payload = Buffer.alloc(37 * channels * bits / 8);
    for (let index = 0; index < 37 * channels; index++) {
      if (bits === 8) payload[index] = 160;
      else if (codec.includes("f32")) {
        if (littleEndian) payload.writeFloatLE(0.25, index * 4);
        else payload.writeFloatBE(0.25, index * 4);
      } else if (littleEndian) payload.writeInt16LE(8192, index * 2);
      else payload.writeInt16BE(8192, index * 2);
    }
    const bytes = Buffer.concat([header, payload, ...(format === "voc" ? [Buffer.from([0])] : [])]);
    const ast = asts.find(ast => ast.id === format)!;
    const probe = ast.probe(bytes, { showPackets: true });
    const stream = probe.streams[0]!;
    assert.equal(stream.codec_name, codec);
    assert.equal(stream.codec_tag, tag);
    assert.equal(stream.codec_tag_string, tagString);
    assert.equal(stream.sample_rate, "8000");
    assert.equal(stream.channels, channels);
    assert.equal(stream.bits_per_sample, bits);
    assert.equal(stream.time_base, "1/8000");
    assert.equal(stream.bit_rate, String(8000 * channels * bits));
    assert.equal(probe.format.format_name, format);
    assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size]),
      [[String(header.length), String(payload.length)]]);
    const track = ast.parse(bytes).tracks[0]!;
    assert.deepEqual(Buffer.concat(track.samples.map(sample => sample.data)), payload);
    assert.equal(track.decodedAudio!.channelData.length, channels);
    for (const channel of track.decodedAudio!.channelData) {
      assert.deepEqual(channel, new Float64Array(37).fill(0.25));
    }
  });
}

for (const [bits, channels] of [[8, 1], [16, 2]] as const) {
  const header = Buffer.alloc(bits === 8 ? 32 : 42);
  Buffer.from("437265617469766520566f6963652046696c651a1a0014011f11", "hex").copy(header);
  header[26] = bits === 8 ? 1 : 9;
  header.writeUIntLE(37 * channels * bits / 8 + (bits === 8 ? 2 : 12), 27, 3);
  if (bits === 8) header[30] = 131;
  else {
    header.writeUInt32LE(8000, 30);
    header[34] = bits;
    header[35] = channels;
    header.writeUInt16LE(4, 36);
  }
  check(`VOC type ${header[26]}`, "voc", header, bits === 8 ? "pcm_u8" : "pcm_s16le", bits, channels, true);
}

for (const littleEndian of [false, true]) {
  const endian = littleEndian ? "le" : "be";
  for (const floating of [false, true]) {
    const header = Buffer.alloc(1024);
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    view.setUint32(0, 0x0001a364, littleEndian);
    view.setFloat32(4, 8000, littleEndian);
    view.setUint32(8, 2, littleEndian);
    view.setUint32(12, floating ? 4 : 2, littleEndian);
    check(`IRCAM ${floating ? "float32" : "PCM16"} ${endian}`, "ircam", header,
      `pcm_${floating ? "f32" : "s16"}${endian}`, floating ? 32 : 16, 2, littleEndian);
  }
  for (const channels of [1, 2]) {
    const header = Buffer.alloc(1024, 32);
    header.write(`NIST_1A\n   1024\nchannel_count -i ${channels}\nsample_count -i 37\nsample_rate -i 8000\nsample_n_bytes -i 2\nsample_byte_format -s2 ${littleEndian ? "01" : "10"}\nsample_coding -s3 pcm\nend_head\n`);
    check(`NIST Sphere ${channels} channels ${endian}`, "nistsphere", header,
      `pcm_s16${endian}`, 16, channels, littleEndian);
  }
}

const au = Buffer.alloc(32);
[0x2e736e64, 32, 148, 3, 8000, 2].forEach((value, index) => au.writeUInt32BE(value, index * 4));
check("AU PCM16", "au", au, "pcm_s16be", 16, 2, false, "0x0003", "[3][0][0][0]");

const caf = Buffer.alloc(68);
caf.write("caff");
caf.writeUInt16BE(1, 4);
caf.write("desc", 8);
caf.writeBigUInt64BE(32n, 12);
caf.writeDoubleBE(8000, 20);
caf.write("lpcm", 28);
caf.writeUInt32BE(4, 36);
caf.writeUInt32BE(1, 40);
caf.writeUInt32BE(2, 44);
caf.writeUInt32BE(16, 48);
caf.write("data", 52);
caf.writeBigUInt64BE(152n, 56);
check("CAF PCM16", "caf", caf, "pcm_s16be", 16, 2, false, "0x6d63706c", "lpcm");
