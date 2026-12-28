import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { extractDocumentImages } from "./images.js";

// Recorded with pdfimages 24.02 and 26.12: red, green, blue, white, repeated in three rows.
const row = [237, 28, 36, 255, 0, 166, 80, 255, 46, 49, 146, 255, 255, 255, 255, 255];

it.each(["cmyk", "uncompressed", "sixteen-bit", "decode-reversed"])("matches Poppler DeviceCMYK samples in %s", name => {
  const input = readFileSync(new URL(`../fixtures/device-cmyk-images/${name}.pdf`, import.meta.url));
  const images = extractDocumentImages(PdfDocument.load(input).cos);
  expect(images).toHaveLength(1);
  expect(images[0]!.bitmap).toEqual({ width: 4, height: 3, data: new Uint8Array([...row, ...row, ...row]) });
});
