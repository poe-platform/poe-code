import assert from "node:assert/strict";
import { it } from "node:test";
import { movAst, parseMp4 } from "./mp4.js";
import fixture from "./fixtures/mov-jpeg2000.json" with { type: "json" };

for (const majorBrand of [undefined, "mjp2", "mp42"]) {
  it(`preserves MOV packets with ${majorBrand ?? "default QuickTime"} branding`, () => {
    const input = parseMp4(new Uint8Array(Buffer.from(fixture.inputHex, "hex")));
    const bytes = movAst().serialize(input, {
      videoCodec: "copy",
      ...(majorBrand === undefined ? {} : { majorBrand })
    });
    const output = parseMp4(bytes);
    assert.equal(Buffer.from(bytes.subarray(4, 8)).toString(), "ftyp");
    assert.equal(Buffer.from(bytes.subarray(8, 12)).toString(), majorBrand ?? "qt  ");
    assert.equal(output.majorBrand, majorBrand ?? "qt  ");
    assert.deepEqual(output.compatibleBrands, ["qt  "]);
    assert.equal(output.containerFormat, "mov");
    assert.equal(output.tracks[0]!.codecDescriptions[0]!.formatFourCC, "mjp2");
    assert.deepEqual(output.tracks[0]!.samples.map(sample => sample.data),
      input.tracks[0]!.samples.map(sample => sample.data));
  });
}
