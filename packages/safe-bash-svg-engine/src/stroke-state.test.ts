import { expect, test } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/xml-ast";
import { renderSvgDocument } from "./index.js";
import { inheritedStyle, svgStyles } from "./style.js";

// SVG 1.1 painting: dasharray:none restores a solid stroke, and the inherited
// miter limit defaults to 4 (PDF's default is 10).
// https://www.w3.org/TR/SVG11/painting.html#StrokeProperties
const dashed = '<svg width="40" height="24"><g fill="none" stroke="black" stroke-width="2" stroke-dasharray="3 2" stroke-dashoffset="1"><path d="M0 4H40"/><g stroke-dasharray="none"><path d="M0 12H40"/></g><path d="M0 20H40"/></g></svg>';

test("clears inherited dashes for a solid descendant and restores dashed siblings", async () => {
  const page = PdfDocument.load(await renderSvgDocument(dashed, "pdf", { dpi: 72 })).getPage(0);
  expect(page.evaluateDisplayList().paths.map(path => path.dashArray ?? [])).toEqual([[3, 2], [], [3, 2]]);
  expect(page.evaluateDisplayList().paths.filter(path => path.dashArray?.length).map(path => path.dashPhase)).toEqual([1, 1]);
});

test("renders the solid descendant without gaps in PNG", async () => {
  const flat = '<svg width="40" height="24" fill="none" stroke="black" stroke-width="2"><path d="M0 4H40" stroke-dasharray="3 2" stroke-dashoffset="1"/><path d="M0 12H40"/><path d="M0 20H40" stroke-dasharray="3 2" stroke-dashoffset="1"/></svg>';
  expect(await renderSvgDocument(dashed, "png")).toEqual(await renderSvgDocument(flat, "png"));
});

test("uses SVG's default miter limit and preserves nested overrides and siblings", async () => {
  const source = '<svg width="100" height="30" fill="none" stroke="black"><path d="M0 20L5 0L10 20"/><g stroke-miterlimit="2"><path d="M20 20L25 0L30 20"/><g style="stroke-miterlimit:8"><path d="M40 20L45 0L50 20"/></g><path d="M60 20L65 0L70 20"/></g><path d="M80 20L85 0L90 20"/></svg>';
  const page = PdfDocument.load(await renderSvgDocument(source, "pdf", { dpi: 72 })).getPage(0);
  expect(page.evaluateDisplayList().paths.map(path => path.miterLimit)).toEqual([4, 2, 8, 2, 4]);
});

test("includes miter limits in inherited CSS presentation properties", () => {
  const root = parseXml('<svg stroke-miterlimit="2"><g><path stroke-miterlimit="inherit"/></g></svg>');
  const styles = svgStyles(root);
  const parent = styles(root.children[0]!, inheritedStyle(styles(root, {})));
  expect(styles(root.children[0]!.children[0]!, inheritedStyle(parent))["stroke-miterlimit"]).toBe("2");
});


test("applies miter limits to PNG stroke joins", async () => {
  const source = (style: string) => `<svg width="40" height="40"><path d="M10 35L20 10L30 35" fill="none" stroke="black" stroke-width="6" ${style}/></svg>`;
  const bevel = await renderSvgDocument(source('stroke-linejoin="bevel"'), "png");
  expect(await renderSvgDocument(source('stroke-miterlimit="2"'), "png")).toEqual(bevel);
  expect(await renderSvgDocument(source('stroke-miterlimit="4"'), "png")).not.toEqual(bevel);
});
