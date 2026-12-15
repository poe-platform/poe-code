import assert from "node:assert/strict";
import { it } from "node:test";
import { decodeWinAnsiByte, dictGet, parseToUnicodeCMap, PdfDocument } from "@poe-code/pdf-ast";
import { courierPdfFont } from "./courier-pdf-font.js";

for (const face of ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"])
it(`preserves the full single-byte WinAnsi Unicode repertoire in ${face}`, () => {
  const document = PdfDocument.create(), font = courierPdfFont(document.cos, face)!;
  const stream = document.cos.resolve(dictGet(font, "ToUnicode"));
  assert.equal(stream?.kind, "stream");
  if (stream?.kind !== "stream") throw new Error("Missing Unicode mapping");
  const bytes = document.cos.decodeStream(stream);
  assert.ok(bytes.length < 4096, "fixed font mapping has bounded storage");
  const map = parseToUnicodeCMap(bytes);
  const codes = Uint8Array.from({length: 224}, (_, index) => index + 32);
  assert.deepEqual(map.decodeBytes(codes).map(glyph => glyph.unicode), Array.from(codes, decodeWinAnsiByte));
  assert.deepEqual(map.decodeBytes(Uint8Array.of(32, 160, 128, 173)).map(glyph => glyph.unicode), [" ", "\u00a0", "€", "\u00ad"]);
});
