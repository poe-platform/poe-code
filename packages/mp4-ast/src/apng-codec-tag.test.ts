import assert from "node:assert/strict";
import { it } from "node:test";
import { apngAst } from "./containers/apng.js";
import fixtures from "./fixtures/apng-frame-count.json" with { type: "json" };

// Recorded FFprobe 7.0.2 reports no codec tag for APNG streams.
for (const { frames, inputHex } of fixtures) {
  it(`reports the zero codec tag while preserving the APNG codec for ${frames} frames`, () => {
    const { streams: [stream] } = apngAst().probe(Buffer.from(inputHex, "hex"));
    assert.equal(stream!.codec_name, "apng");
    assert.equal(stream!.codec_tag_string, "[0][0][0][0]");
    assert.equal(stream!.codec_tag, "0x0000");
  });
}
