import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/exr-codec.json" with { type: "json" };

// FFmpeg n7.0.2 exr.c marks default-gamma EXR as linear before allocating frames.
// Recorded 4x2 scanlines cover RGB, RGBA and gray, half/float, and pixel aspects 1/1.5.
for (const { name, inputHex } of cases) {
  it(`reports linear OpenEXR stream and frame transfer for ${name}`, () => {
    const result = image2Ast().probe(Buffer.from(inputHex, "hex"), { showFrames: true });
    assert.equal(result.streams.length, 1);
    assert.equal(result.frames!.length, 1);
    for (const row of [result.streams[0]!, result.frames![0]!]) {
      assert.equal(row.width, 4);
      assert.equal(row.height, 2);
      assert.equal(row.color_transfer, "linear");
    }
  });
}
