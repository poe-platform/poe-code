import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/qoi-codec.json" with { type: "json" };

// Recorded FFprobe WASM 5.1.4 stream metadata for RGB/RGBA and both color spaces.
for (const { name, inputHex, expected } of cases) {
  it(`reports the QOI codec descriptor and pixel format for ${name}`, () => {
    const result = image2Ast().probe(Buffer.from(inputHex, "hex"), { showFrames: true });
    const stream = result.streams[0]!;
    assert.deepEqual({
      codec_name: stream.codec_name,
      codec_long_name: stream.codec_long_name,
      pix_fmt: stream.pix_fmt
    }, expected);
    assert.equal(stream.width, 4);
    assert.equal(stream.height, 2);
    assert.equal(result.frames![0]!.pix_fmt, expected.pix_fmt);
  });
}
