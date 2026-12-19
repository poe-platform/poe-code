import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { probeMkv } from "./containers/mkv.js";
import { writeVintSize } from "./containers/ebml.js";

// FFmpeg n7.0.2 matroskadec.c leaves native video CodecIDs untagged.
for (const [fixture, codec, width, height] of [
  ["vp8-field-top.mkv", "vp8", 64, 32],
  ["display-unit-ratio.mkv", "h264", 64, 48],
  ["vp9-hdr.webm", "vp9", 32, 24],
  ["dash-vp9-profile2-10.webm", "vp9", 32, 24],
  ["dash-vp9-profile3-12.webm", "vp9", 32, 24],
  ["flv1.mkv", "flv1", 64, 48]
] as const) {
  it(`reports the container video tag without changing geometry: ${fixture}`, () => {
    const probe = probeMkv(readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url)));
    const stream = probe.streams[0]!;
    assert.equal(stream.codec_tag_string, codec === "flv1" ? "FLV1" : "[0][0][0][0]");
    assert.equal(stream.codec_tag, codec === "flv1" ? "0x31564c46" : "0x0000");
    assert.equal(stream.codec_name, codec);
    assert.equal(stream.width, width);
    assert.equal(stream.height, height);
    assert.equal(probe.format.format_name, "matroska,webm");
    if (fixture === "display-unit-ratio.mkv") {
      assert.equal(stream.sample_aspect_ratio, "4:3");
      assert.equal(stream.display_aspect_ratio, "16:9");
    }
  });
}

function element(id: number[], data: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from(id), writeVintSize(data.length), data]);
}

// Minimal track headers exercise explicit tags without invoking a native tool.
for (const kind of ["V_MS/VFW/FOURCC", "V_QUICKTIME", "V_VP8"] as const) {
  it(`retains the explicit ${kind} video tag`, () => {
    const privateData = Buffer.alloc(kind === "V_QUICKTIME" ? 86 : 40);
    privateData.write("avc1", kind === "V_QUICKTIME" ? 4 : 16);
    const track = element([0xae], Buffer.concat([
      element([0xd7], Buffer.from([1])),
      element([0x83], Buffer.from([1])),
      element([0x86], Buffer.from(kind)),
      element([0x63, 0xa2], privateData),
      element([0xe0], Buffer.concat([
        element([0xb0], Buffer.from([64])),
        element([0xba], Buffer.from([48])),
        element([0x2e, 0xb5, 0x24], Buffer.from("I420"))
      ]))
    ]));
    const bytes = Buffer.concat([
      element([0x1a, 0x45, 0xdf, 0xa3], element([0x42, 0x82], Buffer.from("matroska"))),
      element([0x18, 0x53, 0x80, 0x67], element([0x16, 0x54, 0xae, 0x6b], track))
    ]);
    const stream = probeMkv(bytes).streams[0]!;
    assert.equal(stream.codec_tag_string, kind === "V_VP8" ? "I420" : "avc1");
    assert.equal(stream.codec_tag, kind === "V_VP8" ? "0x30323449" : "0x31637661");
  });
}
