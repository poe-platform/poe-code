import assert from "node:assert/strict";
import { it } from "node:test";
import { apngAst } from "./containers/apng.js";
import fixtures from "./fixtures/apng-frame-count.json" with { type: "json" };
import rgbaFixtures from "./fixtures/apng-positions.json" with { type: "json" };

// Recorded FFprobe 7.0.2: 8-bit truecolor APNG without transparency is rgb24.
for (const { frames, inputHex } of fixtures) {
  it(`preserves RGB24 metadata and the RGBA rendering canvas for ${frames} APNG frames`, () => {
    const bytes = Buffer.from(inputHex, "hex");
    const result = apngAst().probe(bytes, { showFrames: true });
    assert.equal(result.streams[0]!.pix_fmt, "rgb24");
    assert.deepEqual(result.frames!.map(frame => frame.pix_fmt), Array(frames).fill("rgb24"));
    const decoded = apngAst().parse(bytes).tracks[0]!.decodedVideoFrames!;
    for (const [index, frame] of decoded.entries()) {
      assert.equal(frame.data.length, frame.width * frame.height * 4);
      for (let offset = 0; offset < frame.data.length; offset += 4) {
        assert.deepEqual(Array.from(frame.data.subarray(offset, offset + 4)), [index, 128, 240, 255]);
      }
    }
  });
}

it("retains RGBA metadata for APNG with an alpha channel", () => {
  const result = apngAst().probe(Buffer.from(rgbaFixtures[0]!.inputHex, "hex"), { showFrames: true });
  assert.equal(result.streams[0]!.pix_fmt, "rgba");
  assert.deepEqual(result.frames!.map(frame => frame.pix_fmt), ["rgba", "rgba"]);
});

it("retains RGBA metadata and transparent pixels for truecolor APNG with tRNS", () => {
  const rgb = Buffer.from(fixtures[0]!.inputHex, "hex");
  // Insert a valid PNG transparency key for the first frame's RGB color.
  const bytes = Buffer.concat([rgb.subarray(0, 33),
    Buffer.from("0000000674524e530000008000f0322eee0d", "hex"), rgb.subarray(33)]);
  const result = apngAst().probe(bytes, { showFrames: true });
  assert.equal(result.streams[0]!.pix_fmt, "rgba");
  assert.deepEqual(result.frames!.map(frame => frame.pix_fmt), ["rgba", "rgba", "rgba"]);
  const decoded = apngAst().parse(bytes).tracks[0]!.decodedVideoFrames!;
  assert.deepEqual(decoded.map(frame => frame.data[3]), [0, 255, 255]);
});
