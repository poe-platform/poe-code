import assert from "node:assert/strict";
import { test } from "node:test";
import sharp, { decodeImage } from "../src/image-ast.js";

test("the selected image runtime forwards AVIF speed", () => {
  const pixels = Uint8Array.from({ length: 16 * 16 * 3 }, (_, index) => {
    const pixel = Math.floor(index / 3), alternate = (pixel % 16 + Math.floor(pixel / 16)) % 2;
    return (alternate ? [0, 128, 255] : [255, 0, 0])[index % 3]!;
  });
  const input = Buffer.concat([Buffer.from("P7\nWIDTH 16\nHEIGHT 16\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"), pixels]);
  const decoded = [1, 8].map(heifSpeed => decodeImage(sharp(input).avif({ quality: 75, heifSpeed, chromaSubsampling: "4:2:0" }).toBufferSync()).data);
  assert.notDeepEqual(decoded[0], decoded[1]);
});
