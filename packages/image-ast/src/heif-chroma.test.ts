import { expect, it } from "vitest";
import sharp from "./index.js";
import { decodeImage, encodeImage } from "./codecs/index.js";

it.each(["heic", "avif"] as const)("encodes unsubsampled %s color", format => {
  const input = decodeImage(undefined, { create: { width: 8, height: 6, channels: 3, background: "red" } });
  const bytes = encodeImage(input, { format, chromaSubsampling: "4:4:4", quality: 75 }).data;
  const type = format === "heic" ? "hvcC" : "av1C", offset = Buffer.from(bytes).indexOf(type);
  expect(offset).toBeGreaterThan(0);
  // Opaque input has one color configuration and no auxiliary alpha configuration.
  expect(format === "heic" ? bytes[offset + 20]! & 3 : bytes[offset + 6]! & 28).toBe(format === "heic" ? 3 : 0);
  expect(decodeImage(bytes)).toMatchObject({ width: 8, height: 6, hasAlpha: false });
});

it.each(["heif", "heic", "avif"] as const)("forwards %s SDK chroma options", format => {
  const image = sharp({ create: { width: 8, height: 6, channels: 3, background: "red" } });
  const bytes = image[format]({ chromaSubsampling: "4:4:4" }).toBufferSync();
  const offset = Buffer.from(bytes).indexOf(format === "avif" ? "av1C" : "hvcC");
  expect(offset).toBeGreaterThan(0);
  expect(format === "avif" ? bytes[offset + 6]! & 28 : bytes[offset + 20]! & 3).toBe(format === "avif" ? 0 : 3);
});
