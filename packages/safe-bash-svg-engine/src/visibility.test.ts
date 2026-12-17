import { expect, test } from "vitest";
import { PdfDocument, decodePng, renderDisplayListToPng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

// SVG visibility is inherited but may be overridden by descendants. Unlike
// display:none, hidden/collapse suppress painting without removing layout.
// https://www.w3.org/TR/SVG11/painting.html#VisibilityProperty
for (const visibility of ["hidden", "collapse"]) {
  test.each([
    [`visibility="${visibility}"`, 'visibility="visible"', ""],
    [`style="visibility:${visibility}"`, 'style="visibility:visible"', ""],
    ['class="hidden"', 'class="visible"', `<style>.hidden { visibility:${visibility} } .visible { visibility:visible }</style>`],
  ])(`restores descendants of ${visibility} groups in PNG and vector PDF: %s`, async (parent, child, css) => {
    const source = `<svg width="20" height="4">${css}<g ${parent} fill="red" transform="translate(4)"><g><rect width="4" height="4"/><rect x="4" width="4" height="4" ${child}/><rect x="8" width="4" height="4" visibility="inherit"/></g></g><g display="none"><rect x="16" width="4" height="4" visibility="visible"/></g></svg>`;
    for (const format of ["png", "pdf"] as const) {
      const bytes = await renderSvgDocument(source, format);
      const page = format === "pdf" ? PdfDocument.load(bytes).getPage(0) : undefined;
      if (page) {
        expect(page.evaluateDisplayList().paths).toHaveLength(1);
        expect(page.evaluateDisplayList().images).toHaveLength(0);
      }
      const image = decodePng(page ? renderDisplayListToPng(page.evaluateDisplayList(), { scale: 4 / 3, transparent: true }) : bytes);
      expect([image.width, image.height]).toEqual([20, 4]);
      for (let x = 0; x < 20; x++) {
        expect([...image.data.slice((20 + x) * 4, (21 + x) * 4)], `${format} pixel ${x}`).toEqual(
          x >= 8 && x < 12 ? [255, 0, 0, 255] : [0, 0, 0, 0]
        );
      }
    }
  });

  test(`restores text spans under ${visibility} roots while retaining hidden advances`, async () => {
    const source = `<svg width="80" height="20" visibility="${visibility}"><text x="0" y="16" font-family="monospace" font-size="10">A<tspan visibility="visible">B</tspan>C<tspan display="none" visibility="visible">D</tspan><tspan visibility="visible">E</tspan></text></svg>`;
    const page = PdfDocument.load(await renderSvgDocument(source, "pdf")).getPage(0);
    const glyphs = page.evaluateDisplayList().glyphs;
    expect(glyphs.map(glyph => glyph.unicode).join("")).toBe("BE");
    const expected = '<svg width="80" height="20"><text x="6" y="16" font-family="monospace" font-size="10">B<tspan x="18">E</tspan></text></svg>';
    expect(await renderSvgDocument(source, "png")).toEqual(await renderSvgDocument(expected, "png"));
  });
}

test("a hidden shape does not paint its fill or stroke while visible siblings still paint", async () => {
  const source = '<svg width="12" height="4"><rect width="4" height="4" visibility="hidden" fill="red" stroke="blue"/><rect x="4" width="4" height="4" visibility="collapse"/><rect x="8" width="4" height="4" fill="blue"/></svg>';
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect([...image.data.slice(4, 8)]).toEqual([0, 0, 0, 0]);
  expect([...image.data.slice(20, 24)]).toEqual([0, 0, 0, 0]);
  expect([...image.data.slice(36, 40)]).toEqual([0, 0, 255, 255]);
});

test("restores visible images without painting hidden siblings in either renderer", async () => {
  const red = await renderSvgDocument('<svg width="2" height="2"><rect width="2" height="2" fill="red"/></svg>', "png");
  const href = `data:image/png;base64,${Buffer.from(red).toString("base64")}`;
  const source = `<svg width="8" height="4"><g visibility="hidden"><image width="4" height="4" href="${href}"/><image x="4" width="4" height="4" href="${href}" visibility="visible"/></g></svg>`;
  for (const format of ["png", "pdf"] as const) {
    const bytes = await renderSvgDocument(source, format);
    const image = decodePng(format === "png" ? bytes : renderDisplayListToPng(
      PdfDocument.load(bytes).getPage(0).evaluateDisplayList(), { scale: 4 / 3, transparent: true }
    ));
    expect([...image.data.slice(4, 8)]).toEqual([0, 0, 0, 0]);
    expect([...image.data.slice(20, 24)]).toEqual([255, 0, 0, 255]);
  }
});
