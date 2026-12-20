import assert from "node:assert/strict";
import { it } from "node:test";
import { ircamAst } from "./containers/ircam.js";

for (const littleEndian of [true, false]) {
  it(`rounds IRCAM rates to nearest even before decoding (${littleEndian ? "LE" : "BE"})`, () => {
    for (const [rate, expected] of [[8000, 8000], [8000.25, 8000], [8000.5, 8000], [8000.75, 8001], [8001.5, 8002], [11025.25, 11025]] as const) {
      const bytes = new Uint8Array(1058), header = new DataView(bytes.buffer);
      header.setUint32(0, 0x0001a364, littleEndian);
      header.setFloat32(4, rate, littleEndian);
      header.setUint32(8, 1, littleEndian);
      header.setUint32(12, 2, littleEndian);
      const doc = ircamAst().parse(bytes);
      assert.equal(doc.tracks[0]!.decodedAudio!.sampleRate, expected);
      assert.equal(doc.durationSeconds, 17 / expected);
      assert.deepEqual(doc.tracks[0]!.samples.map(sample => [sample.offset, sample.duration, sample.size]), [[1024, 17, 34]]);
    }
  });
}
