import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/tga-codec.json" with { type: "json" };

// Recorded FFprobe 5.1.4 metadata; codec name also matches FFmpeg n7.0.2 codec_desc.c.
for (const { name, inputHex } of cases) {
  it(`reports the Targa codec name and dimensions for ${name}`, () => {
    const probe = image2Ast().probe(Buffer.from(inputHex, "hex"), { filename: "/in.tga" });
    const stream = probe.streams[0]!;
    assert.deepEqual({
      codec_name: stream.codec_name, codec_long_name: stream.codec_long_name,
      width: stream.width, height: stream.height
    }, { codec_name: "targa", codec_long_name: "Truevision Targa image", width: 4, height: 2 });
    assert.equal(probe.format.format_name, "image2");
  });
}
