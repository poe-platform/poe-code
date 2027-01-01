import assert from "node:assert/strict";
import { it } from "node:test";
import { getGlyphOutline, MermaidError, renderMermaidPng, renderMermaidSvg } from "./index.js";
import { renderMermaidPdf } from "./pdf.js";

// The embedded font subsets do not contain these characters. Unsupported
// raster labels must fail explicitly, as other unsupported renderer features do.
for (const label of ["\uE000", "\u{F0031}", "\u{1346e}"]) {
  it(`preserves ${label} in SVG and rejects unavailable PNG/PDF glyphs`, () => {
    const source = `flowchart LR\n A["${label}"]`;
    for (const family of ["ui", "mono"] as const) {
      for (const weight of [400, 700] as const) {
        assert.equal(getGlyphOutline(label.codePointAt(0)!, family, weight), undefined);
      }
    }
    assert.ok(renderMermaidSvg(source).svg.includes(label));
    for (const render of [renderMermaidPng, renderMermaidPdf]) {
      assert.throws(() => render(source), (error: unknown) => {
        assert.ok(error instanceof MermaidError);
        assert.equal(error.code, "E_UNSUPPORTED");
        assert.ok(error.message.includes(`U+${label.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`));
        assert.ok(error.message.includes("SVG"));
        return true;
      });
    }
  });
}

it("continues rendering available Latin, Greek, and punctuation glyphs", () => {
  const source = 'flowchart LR\n A["Café Δ → ?"]';
  assert.deepEqual([...renderMermaidPng(source).png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(new TextDecoder().decode(renderMermaidPdf(source).pdf.subarray(0, 5)), "%PDF-");
});
