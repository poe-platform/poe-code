import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/ppm-pixel-format.json" with { type: "json" };

// Independent 4x2 P6 images and recorded FFprobe WASM 5.1.4 output.
// PNM decodes 16-bit big-endian samples into native-endian RGB48.
for (const { name, inputHex, expected } of cases) {
  it(`reports PPM stream and frame precision: ${name}`, () => {
    const probe = image2Ast().probe(Buffer.from(inputHex, "hex"), { showFrames: true });
    assert.equal(probe.streams[0]!.pix_fmt, expected.streams[0]!.pix_fmt);
    assert.equal(probe.frames![0]!.pix_fmt, expected.frames[0]!.pix_fmt);
  });
}
