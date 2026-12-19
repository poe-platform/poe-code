import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/netpbm-codec.json" with { type: "json" };

// Independent 4x2 Netpbm images and recorded FFprobe WASM 5.1.4 output.
// Descriptor spelling also matches FFmpeg n7.0.2 libavcodec/codec_desc.c.
for (const { name, inputHex, expected } of cases) {
  it(`reports Netpbm stream descriptors: ${name}`, () => {
    const { streams } = image2Ast().probe(Buffer.from(inputHex, "hex"));
    const { codec_name, codec_long_name, width, height } = streams[0]!;
    assert.deepEqual({ codec_name, codec_long_name }, expected);
    assert.deepEqual({ width, height }, { width: 4, height: 2 });
  });
}
