import { expect, test } from "vitest";
import { PdfDocument, decodePng, renderDisplayListToPng } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/xml-ast";
import { renderSvgDocument } from "./index.js";
import { svgStyles } from "./style.js";

for (const artwork of [false, true]) {
  for (const stroke of ["initial", "InItIaL", " InItIaL ", "none", "inherit", "red"]) {
    test.each([
      ["presentation", `stroke="${stroke}"`, ""],
      ["inline", `stroke="blue" style="stroke:${stroke}"`, ""],
      ["stylesheet", 'stroke="blue"', `rect { stroke:${stroke} }`],
    ])(`renders stroke=${JSON.stringify(stroke)} in PNG and PDF (artwork=${artwork}): %s`, async (_name, attribute, sheet) => {
      const source = `<svg width="24" height="16"><style>${sheet}</style><g stroke="red" stroke-width="2"><rect x="2" y="2" width="6" height="6" fill="none" ${attribute}/></g>${artwork ? '<path d="M0 0A1 1 0 0 0 0 0"/>' : ""}</svg>`;
      // SVG 2 defines initial stroke as none. librsvg incorrectly inherits red here.
      const expected = Array.from({ length: 24 * 16 }, (_, index) => {
        const x = index % 24, y = Math.floor(index / 24);
        const painted = ["inherit", "red"].includes(stroke)
          && x >= 1 && x < 9 && y >= 1 && y < 9 && !(x >= 3 && x < 7 && y >= 3 && y < 7);
        return painted ? [255, 0, 0, 255] : [0, 0, 0, 0];
      }).flat();
      for (const format of ["png", "pdf"] as const) {
        const bytes = await renderSvgDocument(source, format);
        const page = format === "pdf" ? PdfDocument.load(bytes).getPage(0) : undefined;
        if (page) expect(page.evaluateDisplayList().images).toHaveLength(artwork ? 1 : 0);
        const image = decodePng(page ? renderDisplayListToPng(page.evaluateDisplayList(), { scale: 4 / 3, transparent: true }) : bytes);
        expect([image.width, image.height]).toEqual([24, 16]);
        expect([...image.data], format).toEqual(expected);
      }
    });
  }
}

test.each(["initial", "InItIaL", " InItIaL "])("resolves initial stroke with and without a parent: %s", stroke => {
  const root = parseXml(`<svg stroke="${stroke}"><rect stroke="${stroke}"/></svg>`);
  const styles = svgStyles(root);
  expect(styles(root, {}).stroke).toBe("none");
  expect(styles(root.children[0]!, {}).stroke).toBe("none");
  expect(styles(root.children[0]!, { stroke: "red" }).stroke).toBe("none");
});

test.each([
  ['stroke="initial"', '<rect stroke="inherit"/>'],
  ["", '<rect stroke="initial"/>'],
  ['stroke="red"', '<g stroke="initial"><rect stroke="inherit"/></g>'],
])("propagates the reset stroke to children: %s %s", async (attribute, body) => {
  const source = `<svg width="4" height="4" fill="none" stroke-width="2" ${attribute}>${body.replace("<rect", '<rect x="1" y="1" width="2" height="2"')}</svg>`;
  for (const format of ["png", "pdf"] as const) {
    const bytes = await renderSvgDocument(source, format);
    const image = decodePng(format === "png" ? bytes : renderDisplayListToPng(PdfDocument.load(bytes).getPage(0).evaluateDisplayList(), { scale: 4 / 3, transparent: true }));
    expect([image.width, image.height]).toEqual([4, 4]);
    expect([...image.data]).toEqual(Array(4 * 4 * 4).fill(0));
  }
});
