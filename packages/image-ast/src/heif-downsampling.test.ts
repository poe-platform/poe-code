import { expect, it } from "vitest";
import sharp, { decodeImage, encodeImage } from "./index.js";
import fixtures from "./fixtures/heif-downsampling.json";

// Recorded with ImageMagick 7.1.2-35 (@imagemagick/magick-wasm 0.0.47).
// Compare decoded color with a lossy-codec tolerance, never compressed bytes.
it.each(fixtures)("honors AVIF downsampling on $name", fixture => {
  const input = decodeImage(Buffer.from(fixture.pam, "hex"));
  const pixels = (["nearest-neighbor", "average"] as const).map(chromaDownsampling => {
    const { data: bytes } = encodeImage(input, { format: "avif", quality: 75, chromaSubsampling: "4:2:0", chromaDownsampling });
    const image = decodeImage(bytes);
    expect(image).toMatchObject({ width: 16, height: 16 });
    const reference = Buffer.from(fixture.reference[chromaDownsampling], "hex");
    const error = image.data.reduce((sum, value, i) => sum + Math.abs(value - reference[i]!), 0) / image.data.length;
    expect(error).toBeLessThan(8);
    return image.data;
  });
  expect(pixels[0]).not.toEqual(pixels[1]);
});

it("keeps full-resolution color independent of the downsampling choice", () => {
  const input = decodeImage(Buffer.from(fixtures[1]!.pam, "hex"));
  const pixels = (["nearest-neighbor", "average"] as const).map(chromaDownsampling =>
    decodeImage(encodeImage(input, { format: "avif", quality: 75, chromaSubsampling: "4:4:4", chromaDownsampling }).data).data);
  expect(pixels[0]).toEqual(pixels[1]);
});


it.each(["avif", "heif", "heic"] as const)("forwards %s SDK downsampling", format => {
  const pixels = (["nearest-neighbor", "average"] as const).map(chromaDownsampling =>
    decodeImage(sharp(Buffer.from(fixtures[1]!.pam, "hex"))[format]({
      quality: 75, chromaSubsampling: "4:2:0", chromaDownsampling,
      ...(format === "avif" ? {} : { compression: "av1" as const })
    }).toBufferSync()).data);
  expect(pixels[0]).not.toEqual(pixels[1]);
});
