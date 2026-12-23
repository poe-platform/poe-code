import assert from "node:assert/strict";
import { it } from "node:test";
import { parseAiff, serializeAiff } from "./containers/aiff.js";
import { MediaBudgetTracker } from "./types.js";

const input = Buffer.from("464f524d0000003e41494646434f4d4d000000120001000000080010400bfa0000000000000053534e440000001800000000000000001234dcbb0456f8983456ba990678f766", "hex");

for (const bits of [8, 16, 24, 32]) {
  it(`preserves an explicit AIFC container for signed PCM${bits}`, () => {
    const doc = parseAiff(input);
    const audioCodec = bits === 8 ? "pcm_s8" : `pcm_s${bits}be`;
    const aiff = Buffer.from(serializeAiff(doc, { audioCodec }));
    const aifc = Buffer.from(serializeAiff({ ...doc, containerFormat: "aifc" }, { audioCodec }));
    assert.equal(aiff.toString("ascii", 8, 12), "AIFF");
    assert.equal(aifc.toString("ascii", 8, 12), "AIFC");
    assert.equal(aifc.readUInt32BE(4), aifc.length - 8);
    assert.equal(aifc.toString("ascii", 12, 16), "FVER");
    assert.equal(aifc.readUInt32BE(20), 0xa2805140);
    assert.equal(aifc.toString("ascii", 24, 28), "COMM");
    assert.equal(aifc.readUInt32BE(28), 24);
    assert.equal(aifc.toString("ascii", 50, 54), "NONE");
    assert.equal(aifc.readUInt32BE(34), 8);
    assert.equal(aifc.readUInt32BE(60), 8 + bits);
    assert.deepEqual(aifc.subarray(72), aiff.subarray(54));
    assert.deepEqual(parseAiff(aifc).tracks[0]!.decodedAudio, parseAiff(aiff).tracks[0]!.decodedAudio);
    assert.throws(() => serializeAiff({ ...doc, containerFormat: "aifc" }, {
      audioCodec, budget: new MediaBudgetTracker({ maxOutputBytes: aifc.length - 1 })
    }), /limit/i);
  });
}
