import assert from "node:assert/strict";
import { it } from "node:test";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { image2Ast } from "./containers/adapters.js";
import cases from "./jpeg-pixel-formats.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 showinfo formats for these 11x7 JPEGs.
for (const { pixFmt, jpeg } of cases) {
  for (const progressive of [false, true]) {
    for (const jfif of [false, true]) {
      it(`preserves ${pixFmt} in JPEG stream and frame metadata, progressive=${progressive}, JFIF=${jfif}`, () => {
        let bytes = Buffer.from(jpeg, "base64");
        if (progressive) {
          const image = decodeImage(bytes);
          bytes = Buffer.from(encodeImage(image, {
            format: "jpeg", jpegProgressive: true,
            samplingFactor: image.jpegSamplingFactor!
          }).data);
        }
        assert.equal(bytes[2], 0xff);
        assert.equal(bytes[3], 0xe0);
        if (!jfif) bytes = Buffer.concat([bytes.subarray(0, 2), bytes.subarray(4 + bytes.readUInt16BE(4))]);
        const result = image2Ast().probe(bytes, { showFrames: true });
        assert.equal(result.streams[0]!.pix_fmt, pixFmt);
        assert.equal(result.frames![0]!.pix_fmt, pixFmt);
        assert.equal(result.streams[0]!.width, 11);
        assert.equal(result.streams[0]!.height, 7);
        assert.equal(result.frames![0]!.width, 11);
        assert.equal(result.frames![0]!.height, 7);
      });
    }
  }
}
