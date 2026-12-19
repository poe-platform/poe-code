import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/pgm-pixel-format.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 results for independent 4x2 Netpbm images.
for (const { name, inputHex, expected } of cases) {
  it(`preserves Netpbm stream and frame pixel formats: ${name}`, () => {
    const probe = image2Ast().probe(Buffer.from(inputHex, "hex"), { showFrames: true });
    assert.equal(probe.streams[0]!.pix_fmt, expected.streams[0]!.pix_fmt);
    assert.equal(probe.frames![0]!.pix_fmt, expected.frames[0]!.pix_fmt);
  });
}
