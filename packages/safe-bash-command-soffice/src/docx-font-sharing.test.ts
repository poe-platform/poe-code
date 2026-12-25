import assert from "node:assert/strict";
import { it } from "node:test";
import { docxEmbeddedFont } from "./docx-pdf-font.js";

for (const family of ["Arial", "Times New Roman", "Carlito", "DejaVu Sans", "DejaVu Sans Mono"] as const) {
  for (const [index, style] of ["Regular", "Bold", "Italic", "BoldItalic"].entries()) {
    it(`shares the parsed ${family} ${style} face across layout and body metrics`, () => {
      const selectedStyle = style as "Regular" | "Bold" | "Italic" | "BoldItalic";
      // Exercise both cache population orders across independent physical faces.
      const firstBody = index % 2 === 0;
      const first = docxEmbeddedFont(selectedStyle, family, firstBody);
      const second = docxEmbeddedFont(selectedStyle, family, !firstBody);
      assert.ok(first.bytes === second.bytes, "retain one decompressed font buffer per physical face");
      assert.equal(first.getGlyphId, second.getGlyphId, "reuse parsed glyph lookup state");
      assert.equal(first.getGlyphOutline, second.getGlyphOutline, "reuse parsed outline state");
      assert.notEqual(first, second, "keep body and layout width overrides separate");
      assert.equal(docxEmbeddedFont(selectedStyle, family, firstBody), first);
      assert.equal(docxEmbeddedFont(selectedStyle, family, !firstBody), second);
    });
  }
}
