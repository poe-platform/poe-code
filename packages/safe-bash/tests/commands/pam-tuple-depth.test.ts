import assert from "node:assert/strict";
import test from "node:test";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

for (const alpha of [false, true]) {
  test(`bundled PAM encoder uses the native one-bit grayscale tuple, alpha=${alpha}`, () => {
    const input = Buffer.concat([
      Buffer.from("P7\nWIDTH 4\nHEIGHT 2\nDEPTH 2\nMAXVAL 255\nTUPLTYPE GRAYSCALE_ALPHA\nENDHDR\n"),
      Buffer.from([0, 255, 1, 0, 17, 1, 63, 85, 127, 127, 128, 128, 254, 170, 255, 254])
    ]);
    const output = encodeImage({ ...decodeImage(input), hasAlpha: alpha }, { format: "pam", netpbmDepth: 1 });
    assert.deepEqual(Buffer.from(output.data), Buffer.concat([
      Buffer.from(`P7\nWIDTH 4\nHEIGHT 2\nDEPTH ${alpha ? 2 : 1}\nMAXVAL 1\nTUPLTYPE BLACKANDWHITE${alpha ? "_ALPHA" : ""}\nENDHDR\n`),
      Buffer.from(alpha ? [0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1] : [0, 0, 0, 0, 0, 1, 1, 1])
    ]));
  });
}
