import { expect, it } from "vitest";
import sharp from "./index.js";
import { decodeImage, encodeImage } from "./codecs/index.js";

const rgb = Uint8Array.from({ length: 16 * 16 * 3 }, (_, index) => {
  const pixel = Math.floor(index / 3), alternate = (pixel % 16 + Math.floor(pixel / 16)) % 2;
  return (alternate ? [0, 128, 255] : [255, 0, 0])[index % 3]!;
});
const pam = Buffer.concat([Buffer.from("P7\nWIDTH 16\nHEIGHT 16\nDEPTH 3\nMAXVAL 255\nTUPLTYPE RGB\nENDHDR\n"), rgb]);
const input = decodeImage(pam);

it("forwards AV1 speed and retains the default of 8", () => {
  const pixels = [0, 1, 8, 9, undefined].map(heifSpeed => decodeImage(encodeImage(input, {
    format: "avif", quality: 75, chromaSubsampling: "4:2:0", ...(heifSpeed === undefined ? {} : { heifSpeed })
  }).data).data);
  expect(pixels[1]).not.toEqual(pixels[2]);
  expect(pixels[4]).toEqual(pixels[2]);
});

it.each([-1, 10, 1.5, NaN, Infinity])("rejects unsupported AV1 speed %s", heifSpeed => {
  expect(() => encodeImage(input, { format: "avif", heifSpeed })).toThrow("HEIF AV1 speed must be an integer from 0 to 9");
});

it.each(["avif", "heif", "heic"] as const)("forwards %s SDK speed", format => {
  const pixels = [1, 8].map(heifSpeed => decodeImage(sharp(pam)[format]({
    quality: 75, heifSpeed, chromaSubsampling: "4:2:0", ...(format === "avif" ? {} : { compression: "av1" as const })
  }).toBufferSync()).data);
  expect(pixels[0]).not.toEqual(pixels[1]);
});
