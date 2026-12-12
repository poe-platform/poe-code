import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, type Standard14FontName } from "@poe-code/pdf-ast";
import { writePdfa } from "./pdfa.js";

it("embedding every standard text face preserves outlines and layout, including euro and punctuation advances", () => {
  const doc = PdfDocument.create(), page = doc.addPage({width: 400, height: 420});
  const fonts: Standard14FontName[] = ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique",
    "Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic", "Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"];
  for (const [index, font] of fonts.entries()) page.drawText("café € @ « » ‹ › 5 ø", {font, size: 14, x: 20, y: 390 - index * 30});
  const ordinary = PdfDocument.load(doc.save());
  writePdfa(doc, 1);
  const archived = PdfDocument.load(doc.save());
  assert.equal(archived.extractText(), ordinary.extractText());
  assert.deepEqual(archived.getPage(0).renderToPng(), ordinary.getPage(0).renderToPng());
});
