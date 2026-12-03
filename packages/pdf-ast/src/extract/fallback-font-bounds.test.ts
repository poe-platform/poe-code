import { expect, it } from "vitest";
import { cosDict, cosName, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";

for (const [resource, baseFont] of [["F1", "Helvetica"], ["Courier", "Courier"], ["Times-Roman", "Times-Roman"]] as const) {
  for (const matrix of ["1 0 0 1", "0 1 -1 0", "-1 0 0 1"]) {
    it(`uses ${baseFont} fallback bounds for unresolved ${resource} with matrix ${matrix}`, () => {
      const doc = PdfDocument.create(), page = doc.addPage();
      page.setRawContentStream(`BT /${resource} 12 Tf ${matrix} 72 400 Tm (Hello) Tj ET`);
      const fallback = page.evaluateDisplayList().glyphs;
      dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({
        [resource]: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(baseFont) }),
      }) }));
      const explicit = page.evaluateDisplayList().glyphs;
      expect(fallback).toHaveLength(5);
      expect(fallback.map(glyph => glyph.bbox)).toEqual(explicit.map(glyph => glyph.bbox));
    });
  }
}
