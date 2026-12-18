import { expect, test } from "vitest";
import { decodePng, PdfDocument, renderDisplayListToPngSteps } from "@poe-code/pdf-ast";
import { drainCooperativeSteps } from "safe-bash-contracts/yield";
import { renderSvgDocument } from "./index.js";

// SVG length semantics: horizontal/vertical percentages use their viewport axis;
// radii and stroke widths use sqrt((width² + height²) / 2); em uses font size.
const cases = [
  ["percentage rectangle", '<rect x="25%" y="25%" width="50%" height="50%" fill="red"/>', [10, 6], [2, 2]],
  ["inherited em geometry", '<g font-size="8"><g font-size="150%"><rect x="1em" y="0.25em" width="1em" height="0.5em" fill="red"/></g></g>', [14, 5], [26, 5]],
  ["ex geometry", '<rect font-size="8" x="1ex" y="1ex" width="2ex" height="1ex" fill="red"/>', [6, 6], [14, 6]],
  ["relative dashes", '<path d="M0 8H32" font-size="8" stroke="red" stroke-width="4" stroke-dasharray="1em 1em"/>', [4, 8], [12, 8]],
  ["CSS em geometry", '<style>rect { font-size:8px; width:2em; height:1em }</style><rect fill="red"/>', [12, 4], [20, 4]],
  ["percentage circle radius", '<circle cx="50%" cy="50%" r="20%" fill="red"/>', [19, 8], [22, 8]],
  ["percentage stroke width", '<path d="M16 0V16" stroke="red" stroke-width="20%"/>', [17, 8], [19, 8]],
  ["skewX", '<rect width="8" height="8" transform="skewX(45)" fill="red"/>', [10, 6], [1, 6]],
  ["skewY", '<rect width="8" height="8" transform="skewY(45)" fill="red"/>', [6, 10], [6, 1]],
  ["nested viewport clipping", '<svg x="8" y="4" width="8" height="8" viewBox="0 0 4 4"><rect width="200%" height="100%" fill="red"/></svg>', [10, 6], [18, 6]],
] as const;

test.each(cases)("resolves %s in PNG and PDF", async (_name, body, painted, empty) => {
  const source = `<svg width="32" height="16">${body}</svg>`;
  for (const format of ["png", "pdf"] as const) {
    const bytes = await renderSvgDocument(source, format);
    const png = format === "png" ? bytes : await drainCooperativeSteps(renderDisplayListToPngSteps(
      PdfDocument.load(bytes).getPage(0).evaluateDisplayList(), { scale: 96 / 72, transparent: true }
    ), new AbortController().signal);
    const image = decodePng(png);
    expect([image.width, image.height]).toEqual([32, 16]);
    for (const [position, expected] of [[painted, [255, 0, 0, 255]], [empty, [0, 0, 0, 0]]] as const) {
      const offset = (position[1] * image.width + position[0]) * 4;
      expect([...image.data.slice(offset, offset + 4)], format).toEqual(expected);
    }
  }
});

test.each(["", 'opacity="1"'])("resolves em root dimensions against the root's computed font size (%s)", async opacity => {
  const source = `<svg width="4em" height="2em" style="font-size:8px"><rect width="100%" height="100%" fill="red" ${opacity}/></svg>`;
  const image = decodePng(await renderSvgDocument(source, "png"));
  expect([image.width, image.height]).toEqual([32, 16]);
  expect([...image.data.slice(-4)]).toEqual([255, 0, 0, 255]);
  await expect(renderSvgDocument(source, "png", { maxPixels: 511 })).rejects.toThrow("pixel limit");
});

test.each([['x="50%" y="75%"', 'x="16" y="12"'], ['x="1em" y="1.5em"', 'x="8" y="12"']])("resolves text positions %s", async (relative, absolute) => {
  // Force the same renderer for the numeric reference so font metrics match.
  const svg = (position: string) => `<svg width="32" height="16"><text font-size="8" ${position} opacity="1">A</text></svg>`;
  const expected = decodePng(await renderSvgDocument(svg(absolute), "png"));
  const actual = decodePng(await renderSvgDocument(svg(relative).replace(' opacity="1"', ''), "png"));
  expect(actual.data).toEqual(expected.data);
  expect(actual.data.some((value, offset) => offset % 4 === 3 && value > 0)).toBe(true);
});


test("keeps font-relative geometry as PDF vectors and enforces existing boundaries", async () => {
  const source = '<svg width="32" height="16"><rect font-size="8" width="2em" height="1em"/></svg>';
  const page = PdfDocument.load(await renderSvgDocument(source, "pdf")).getPage(0);
  expect(page.evaluateDisplayList().paths).toHaveLength(1);
  await expect(renderSvgDocument(source, "png", { maxNodes: 1 })).rejects.toThrow();
  const reason = new Error("cancel relative layout");
  await expect(renderSvgDocument(source, "png", { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  await expect(renderSvgDocument(source.replace('</svg>', '<image href="https://example.com/image.png"/></svg>'), "png")).rejects.toThrow("External SVG resources");
  await expect(renderSvgDocument(source.replace('2em', '-2em'), "png")).rejects.toThrow("Negative SVG rectangle");
});

test("uses the same default em size in vector and artwork geometry", async () => {
  for (const opacity of ["", 'opacity="1"']) {
    const image = decodePng(await renderSvgDocument(`<svg width="64" height="32"><rect x="1em" width="2em" height="1em" fill="red" ${opacity}/></svg>`, "png"));
    const offset = (4 * 64 + 44) * 4;
    expect([...image.data.slice(offset, offset + 4)], opacity).toEqual([255, 0, 0, 255]);
  }
});
