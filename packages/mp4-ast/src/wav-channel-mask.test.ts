import assert from "node:assert/strict";
import { it } from "node:test";
import { parseWav, probeWavSource, probeWavStream, serializeWav, wavAst } from "./index.js";
import { readWavHeader, readWavSourceHeader, readWavStreamHeader } from "./containers/wav-header.js";

const header = "52494646ffffffff57415645666d742028000000feff0600401f0000007701000c001000160010003f0000000100000000001000800000aa00389b716461746100000000";

it("retains extensible WAV speaker masks in byte, range, stream and decoded PCM reads", async () => {
  for (const mask of [0, 0x3f, 0x60f, 0x707]) {
    const bytes = Buffer.from(header, "hex");
    bytes.writeUInt32LE(mask, 40);
    assert.equal(readWavHeader(bytes).channelMask, mask);
    const source = await readWavSourceHeader({ size: bytes.length, async read(offset, length) {
      assert.ok(length <= 16);
      return bytes.subarray(offset, offset + Math.min(length, 3));
    } });
    assert.equal(source.channelMask, mask);
    const streamed = await readWavStreamHeader((async function* () {
      for (const byte of bytes) yield Uint8Array.of(byte);
    })());
    assert.equal(streamed.channelMask, mask);
    assert.equal(parseWav(bytes).tracks[0]!.decodedAudio!.channelMask, mask);
  }
});

it("rejects incomplete extensible WAV format declarations", () => {
  for (const [offset, value] of [[16, 16], [36, 0]] as const) {
    const bytes = Buffer.from(header, "hex");
    bytes.writeUInt16LE(value, offset);
    assert.throws(() => readWavHeader(bytes), /Invalid WAV extensible format/);
  }
});

for (const mask of [0, 0x3f, 0x60f, 0x707]) {
  for (const audioCodec of ["pcm_s16le", "pcm_f32le", "copy"]) {
    it(`preserves explicit WAV mask ${mask} when writing ${audioCodec}`, () => {
      const input = Buffer.from(header, "hex");
      input.writeUInt32LE(mask, 40);
      // Include one PCM frame so the packet-copy path has a packet.
      input.writeUInt32LE(12, 64);
      const doc = parseWav(Buffer.concat([input, Buffer.alloc(12)]));
      const bytes = Buffer.from(serializeWav(doc, { audioCodec }));
      assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
      assert.equal(bytes.readUInt32LE(16), 40);
      assert.equal(bytes.readUInt16LE(20), 0xfffe);
      assert.equal(bytes.readUInt16LE(36), 22);
      assert.equal(bytes.readUInt16LE(38), audioCodec === "pcm_f32le" ? 32 : 16);
      assert.equal(bytes.readUInt32LE(40), mask);
      assert.equal(bytes.subarray(44, 60).toString("hex"),
        `${audioCodec === "pcm_f32le" ? "03" : "01"}00000000001000800000aa00389b71`);
      assert.equal(parseWav(bytes).tracks[0]!.decodedAudio!.channelMask, mask);
    });
  }
}

for (const channels of [1, 2]) {
  for (const channelMask of [undefined, channels === 1 ? 4 : 3]) {
    for (const [bits, rate, extended] of [[16, 8000, false], [16, 48000, false], [16, 48001, true], [16, 96000, true], [24, 8000, true], [32, 8000, true], [64, 8000, true]] as const) {
      it(`selects the PCM${bits} WAV header at ${rate} Hz with ${channels} channels and mask ${channelMask}`, () => {
        const input = Buffer.from("UklGRi4AAABXQVZFZm10IBAAAAABAAEAAHcBAADuAgACABAAZGF0YQoAAAAAgAD/AAAAAQB/", "base64");
        input.writeUInt16LE(channels, 22);
        input.writeUInt32LE(rate, 24);
        input.writeUInt32LE(rate * channels * 2, 28);
        input.writeUInt16LE(channels * 2, 32);
        const doc = parseWav(input);
        const track = doc.tracks[0]!;
        const bytes = Buffer.from(serializeWav({ ...doc, tracks: [{ ...track,
          decodedAudio: { ...track.decodedAudio!, channelMask }
        }] }, { audioCodec: `pcm_s${bits}le` }));
        assert.equal(bytes.readUInt32LE(4), bytes.length - 8);
        assert.equal(bytes.readUInt32LE(16), extended ? 40 : 16);
        assert.equal(bytes.readUInt16LE(20), extended ? 0xfffe : 1);
        if (extended) {
          assert.equal(bytes.readUInt16LE(36), 22);
          assert.equal(bytes.readUInt16LE(38), bits);
          assert.equal(bytes.readUInt32LE(40), channels === 1 ? 4 : 3);
          assert.equal(bytes.subarray(44, 60).toString("hex"), "0100000000001000800000aa00389b71");
        }
        const decoded = parseWav(bytes).tracks[0]!.decodedAudio!;
        assert.deepEqual(decoded.channelData.map(channel => Array.from(channel)),
          parseWav(input).tracks[0]!.decodedAudio!.channelData.map(channel => Array.from(channel)));
      });
    }
  }
}

for (const [mask, channels, layout] of [
  [63, 6, "5.1"], [12, 2, "2 channels (FC+LFE)"], [4, 1, "mono"], [3, 2, "stereo"],
  [0, 2, undefined], [63, 2, undefined],
  [undefined, 1, undefined], [undefined, 2, undefined], [undefined, 6, undefined]
] as const) for (const bits of [16, 24]) {
  it(`preserves WAV mask ${mask} with ${channels} channels and ${bits}-bit samples without reading audio payloads`, async () => {
    const extensible = Buffer.from(header, "hex"), payload = 65536;
    const head = mask === undefined ? Buffer.concat([extensible.subarray(0, 36), extensible.subarray(60)]) : extensible;
    const blockAlign = channels * bits / 8;
    if (mask === undefined) {
      head.writeUInt32LE(16, 16);
      head.writeUInt16LE(1, 20);
    } else {
      head.writeUInt16LE(bits, 38);
      head.writeUInt32LE(mask, 40);
    }
    head.writeUInt32LE(head.length + payload - 8, 4);
    head.writeUInt16LE(channels, 22);
    head.writeUInt32LE(8000 * blockAlign, 28);
    head.writeUInt16LE(blockAlign, 32);
    head.writeUInt16LE(bits, 34);
    head.writeUInt32LE(payload, head.length - 4);
    const options = { showFrames: true, showPackets: true };
    const source = await probeWavSource({ size: head.length + payload, async read(offset, length) {
      assert.ok(offset + length <= head.length, "must not read PCM payload");
      return head.subarray(offset, offset + Math.min(length, 3));
    } }, options);
    const streamed = await probeWavStream((async function* () {
      for (const byte of head) yield Uint8Array.of(byte);
      const chunk = new Uint8Array(1024);
      for (let offset = 0; offset < payload; offset += chunk.length) yield chunk;
    })(), options);
    const resident = wavAst().probe(Buffer.concat([head, Buffer.alloc(payload)]), options);
    for (const result of [source, streamed, resident]) {
      assert.equal(result.streams[0]!.channels, channels);
      assert.equal(result.streams[0]!.channel_layout, layout);
      assert.ok([...result.packets!].length > 0);
      assert.ok([...result.frames!].length > 0);
    }
  });
}
