import { expect, test } from "vitest";
import { PdfDocument, decodePng, renderDisplayListToPng } from "@poe-code/pdf-ast";
import { parseXml } from "@poe-code/xml-ast";
import { renderSvgDocument } from "./index.js";
import { svgStyles } from "./style.js";

for (const keyword of ["inherit", "unset"]) for (const property of ["fill", "stroke"]) for (const artwork of [false, true]) for (const parent of ["red", undefined]) {
  const mixedCase = keyword === "inherit" ? "InHeRiT" : "UnSeT";
  test.each([
    ["lowercase", `${property}="${keyword}"`, "", ""],
    ["mixed case", `${property}="${mixedCase}"`, "", ""],
    ["whitespace", `${property}=" ${mixedCase} "`, "", ""],
    ["inline", `${property}="blue" style="${property}: ${mixedCase} "`, "", ""],
    ["stylesheet", `${property}="blue"`, `rect { ${property}: ${mixedCase} }`, ""],
    ["user stylesheet", "", "", `rect { ${property}: ${mixedCase} }`],
  ])(`resolves ${property}=${keyword} in PNG and PDF (artwork=${artwork}, parent=${parent}): %s`, async (_name, attribute, sheet, stylesheet) => {
    const root = parseXml(`<svg><style>${sheet}</style><rect ${attribute}/></svg>`);
    const styles = svgStyles(root, stylesheet);
    expect(styles(root.children[1]!, { [property]: "red" })[property]).toBe("red");
    expect(styles(root.children[1]!, {})[property]).toBeUndefined();

    const source = `<svg width="24" height="16"><style>${sheet}</style><g ${parent ? `${property}="${parent}"` : ""} stroke-width="2"><rect x="2" y="2" width="6" height="6" ${property === "stroke" ? 'fill="none"' : ""} ${attribute}/></g>${artwork ? '<path d="M0 0A1 1 0 0 0 0 0"/>' : ""}</svg>`;
    // These integer-aligned fill/stroke pixels match librsvg 2.58.0/Cairo.
    const expected = Array.from({ length: 24 * 16 }, (_, index) => {
      const x = index % 24, y = Math.floor(index / 24);
      const painted = property === "fill" ? x >= 2 && x < 8 && y >= 2 && y < 8
        : x >= 1 && x < 9 && y >= 1 && y < 9 && !(x >= 3 && x < 7 && y >= 3 && y < 7);
      return painted && (parent || property === "fill") ? [parent ? 255 : 0, 0, 0, 255] : [0, 0, 0, 0];
    }).flat();
    for (const format of ["png", "pdf"] as const) {
      const bytes = await renderSvgDocument(source, format, { stylesheet });
      const page = format === "pdf" ? PdfDocument.load(bytes).getPage(0) : undefined;
      if (page) expect(page.evaluateDisplayList().images).toHaveLength(artwork ? 1 : 0);
      const image = decodePng(page ? renderDisplayListToPng(page.evaluateDisplayList(), { scale: 4 / 3, transparent: true }) : bytes);
      expect([image.width, image.height]).toEqual([24, 16]);
      expect([...image.data], format).toEqual(expected);
    }
  });
}

test.each(["inherit", "InHeRiT", " INHERIT ", "unset", "UnSeT", " UNSET "])("preserves XML identifiers and literal CSS values: %s", id => {
  const root = parseXml(`<svg><rect id="${id}" class="${id}" fill="url(#Paint)" stroke="currentColor" style="font-family:'Mixed Case'; --Literal:MixedCase"/></svg>`);
  expect(svgStyles(root)(root.children[0]!, {})).toMatchObject({
    id, class: id, fill: "url(#Paint)", stroke: "currentColor", "font-family": '"Mixed Case"', "--Literal": "MixedCase",
  });
});
