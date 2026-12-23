import assert from "node:assert/strict";
import { it } from "node:test";
import { parseWav, probeWavSource, probeWavStream, wavAst } from "./index.js";

function fixture() {
  const bytes = Buffer.alloc(52);
  bytes.write("RIFF"); bytes.writeUInt32LE(44, 4); bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20);
  bytes.writeUInt32LE(8000, 24); bytes.writeUInt32LE(16000, 28);
  bytes.writeUInt16LE(2, 32); bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36); bytes.writeUInt32LE(8, 40);
  [100, 200, 300, 400].forEach((value, index) => bytes.writeInt16LE(value, 44 + index * 2));
  return bytes;
}

for (const options of [{}, { showPackets: true }, { showFrames: true }]) {
  it(`rejects zero-channel WAV probing across buffer, source, and stream paths: ${JSON.stringify(options)}`, async () => {
    const bytes = fixture();
    const error = { message: "Decoder requires channel layout to be set" };
    assert.throws(() => wavAst().probe(bytes, options), error);
    await assert.rejects(probeWavSource({ size: bytes.length, async read(offset, length) {
      return bytes.subarray(offset, offset + length);
    } }, options), error);
    await assert.rejects(probeWavStream((async function* () { yield bytes; })(), options), error);
  });
}

it("rejects zero-channel WAV decoding while retaining samples for stream copy", () => {
  const bytes = fixture();
  assert.throws(() => parseWav(bytes), { message: "Decoder requires channel layout to be set" });
  const doc = parseWav(bytes, { decodeAudio: false });
  assert.equal(doc.tracks[0]!.codecDescriptions[0]!.channels, 0);
  assert.deepEqual(Buffer.concat(doc.tracks[0]!.samples.map(sample => Buffer.from(sample.data))), bytes.subarray(44));
});
