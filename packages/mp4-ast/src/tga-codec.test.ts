import assert from "node:assert/strict";
import { it } from "node:test";
import { image2Ast } from "./containers/adapters.js";
import cases from "./fixtures/tga-codec.json" with { type: "json" };

// Recorded FFprobe 5.1.4 metadata; codec name also matches FFmpeg n7.0.2 codec_desc.c.
for (const { name, inputHex, pixFmt } of cases) {
  it(`reports the Targa codec, pixel format and dimensions for ${name}`, () => {
    const probe = image2Ast().probe(Buffer.from(inputHex, "hex"), { filename: "/in.tga", showFrames: true });
    const stream = probe.streams[0]!;
    assert.deepEqual({
      codec_name: stream.codec_name, codec_long_name: stream.codec_long_name,
      width: stream.width, height: stream.height, pix_fmt: stream.pix_fmt
    }, { codec_name: "targa", codec_long_name: "Truevision Targa image", width: 4, height: 2, pix_fmt: pixFmt });
    assert.deepEqual(probe.frames?.map(frame => frame.pix_fmt), [pixFmt]);
    assert.equal(probe.format.format_name, "image2");
  });
}
