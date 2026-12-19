import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/exr-codec.json" with { type: "json" };

// Recorded EXR fixtures; long name from FFmpeg n7.0.2 libavcodec/codec_desc.c.
for (const { name, inputHex, expected } of cases) {
  it(`reports the OpenEXR codec name and dimensions for ${name}`, () => {
    const probe = image2Ast().probe(Buffer.from(inputHex, "hex"));
    const stream = probe.streams[0]!;
    assert.deepEqual({
      codec_name: stream.codec_name, codec_long_name: stream.codec_long_name,
      width: stream.width, height: stream.height
    }, { ...expected.streams[0], width: 4, height: 2 });
  });
}
