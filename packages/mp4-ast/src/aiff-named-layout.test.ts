import assert from "node:assert/strict";
import { it } from "node:test";
import { aiffAst, parseAiff } from "./containers/aiff.js";

// Recorded FFprobe 5.1.4 layouts for explicit Core Audio CHAN tags.
for (const [tag, channels, layout] of [
  [100, 1, "mono"], [101, 2, "stereo"],
  [102, 2, "stereo"], [104, 2, "stereo"], [105, 2, "stereo"], [106, 2, "stereo"],
  [108, 4, "quad"], [113, 3, "3.0"], [115, 4, "4.0"],
  [117, 5, "5.0(side)"], [121, 6, "5.1(side)"],
  [131, 3, "3.0(back)"], [132, 4, "quad(side)"], [133, 3, "2.1"],
  [134, 4, "4 channels (FL+FR+LFE+BC)"], [136, 4, "3.1"],
  [149, 2, "2 channels (FC+LFE)"]
] as const) {
  it(`reads AIFF named tag ${tag} without decoding PCM`, () => {
    const bytes = Buffer.alloc(74 + channels * 32);
    bytes.set(Buffer.from("464f524d0000000041494646434f4d4d000000120000000000100010400bfa000000000000004348414e0000000c00000000000000000000000053534e44000000000000000000000000", "hex"));
    bytes.writeUInt32BE(bytes.length - 8, 4);
    bytes.writeUInt16BE(channels, 20);
    bytes.writeUInt32BE(tag * 65536 + channels, 46);
    bytes.writeUInt32BE(8 + channels * 32, 62);
    const track = parseAiff(bytes, { decodeAudio: false }).tracks[0]!;
    assert.equal(track.decodedAudio, undefined);
    assert.equal(track.codecDescriptions[0]!.channels, channels);
    const stream = aiffAst().probe(bytes).streams[0]!;
    assert.equal(stream.codec_name, "pcm_s16be");
    assert.equal(stream.channels, channels);
    assert.equal(stream.channel_layout, layout);

    // COMM remains authoritative, even when it disagrees with a named layout.
    bytes.writeUInt16BE(channels + 1, 20);
    const mismatched = aiffAst().probe(bytes).streams[0]!;
    assert.equal(mismatched.channels, channels + 1);
    assert.equal(mismatched.channel_layout, undefined);
  });
}

it("does not infer named layouts from unknown tags or malformed tag channel counts", () => {
  const bytes = Buffer.from("464f524d0000005241494646434f4d4d000000120002000000040010400bfa000000000000004348414e0000000c00000000000000000000000053534e4400000018000000000000000003e8232807d01f400bb81b580fa01770", "hex");
  for (const tag of [0, 0xffff0002, 0x00650001, 0x006c0002]) {
    bytes.writeUInt32BE(tag, 46);
    const stream = aiffAst().probe(bytes).streams[0]!;
    assert.equal(stream.channels, 2);
    assert.equal(stream.channel_layout, undefined);
  }
});
