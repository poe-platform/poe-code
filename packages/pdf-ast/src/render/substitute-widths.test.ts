import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { cosArray, cosDict, cosName, cosNumber, dictSet } from "../ast.js";

it.each([0, 500, 700])("keeps regular Helvetica outlines at authored width %s", width => {
  const doc = PdfDocument.create(), page = doc.addPage([100, 50]);
  const font = cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") });
  dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F: font }) }));
  page.setRawContentStream("BT /F 20 Tf 10 20 Td (c) Tj ET");
  const original = page.evaluateDisplayList().glyphs[0]!;
  dictSet(font, "FirstChar", cosNumber(99));
  dictSet(font, "Widths", cosArray([cosNumber(width)]));
  const explicit = page.evaluateDisplayList().glyphs[0]!;
  expect(explicit.outline).toEqual(original.outline);
  expect(explicit.advanceWidth).toBeCloseTo(width / 50, 8);
});

it("fits nonembedded ArialNarrow outlines without changing authored text geometry", () => {
  const doc = PdfDocument.load(readFileSync(new URL("../fixtures/pdfjs-ArialNarrow.pdf", import.meta.url)));
  const page = doc.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  expect(glyphs.map(glyph => glyph.unicode).join("")).toBe("Accessory facilities");
  const widths = [547, 404, 404, 452, 404, 404, 452, 261, 404, 238, 238, 452, 404, 190, 190, 190, 238, 190, 452, 404];
  let x = 10;
  for (const [index, glyph] of glyphs.entries()) {
    expect(glyph.matrix[4]).toBeCloseTo(x, 8);
    expect(glyph.advanceWidth).toBeCloseTo(widths[index]! / 50, 8);
    x += widths[index]! / 50;
  }
  for (const mode of ["raw", "layout", undefined] as const) {
    expect(doc.extractText(mode).trim()).toBe("Accessory facilities");
  }
  // The repeated c/e/s/o bodies must leave white space before the next glyph.
  for (let index = 1; index < 7; index++) {
    const glyph = glyphs[index]!, next = glyphs[index + 1]!;
    const right = Math.max(...glyph.outline!.segments.flatMap(segment => segment.kind === "close" ? [] :
      segment.kind === "cubic" ? [segment.x, segment.x1, segment.x2] : [segment.x]));
    const left = Math.min(...next.outline!.segments.flatMap(segment => segment.kind === "close" ? [] :
      segment.kind === "cubic" ? [segment.x, segment.x1, segment.x2] : [segment.x]));
    expect(right).toBeLessThan(left);
  }
});
