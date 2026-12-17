import { expect, test } from "vitest";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

const red = '<svg width="8" height="8"><rect width="8" height="8" fill="red"/></svg>';
const blue = '<svg width="16" height="8"><rect width="16" height="8" fill="blue"/></svg>';

test("keeps document page sizes, order and painting", async () => {
  const doc = PdfDocument.load(await renderSvgDocument([red, blue], "pdf"));
  expect(doc.getPages().map(page => page.width)).toEqual([6, 12]);
  expect(doc.getPages().map(page => page.evaluateDisplayList().paths[0]?.fillColor)).toEqual([{ r: 1, g: 0, b: 0 }, { r: 0, g: 0, b: 1 }]);
});

test.each(["ps", "eps"] as const)("keeps vector colors and page sizes in %s", async format => {
  const output = new TextDecoder().decode(await renderSvgDocument([red, blue], format));
  expect(output).toContain("%%BoundingBox: 0 0 12 6");
  expect(output).toContain("%%Pages: 2");
  expect(output.indexOf("1 0 0 setrgbcolor")).toBeLessThan(output.indexOf("0 0 1 setrgbcolor"));
  expect(output).toContain("%%PageBoundingBox: 0 0 6 6");
  expect(output).toContain("%%PageBoundingBox: 0 0 12 6");
  expect(output.includes("setpagedevice")).toBe(format === "ps");
});

test("SVG output round-trips painted pixels and physical dimensions", async () => {
  const output = new TextDecoder().decode(await renderSvgDocument(red, "svg"));
  const png = decodePng(await renderSvgDocument(output, "png"));
  expect([png.width, png.height]).toEqual([8, 8]);
  expect([...png.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
});

test("PostScript composites transparency on white", async () => {
  const output = new TextDecoder().decode(await renderSvgDocument('<svg width="1" height="1"><rect width="1" height="1" fill="red" fill-opacity="0.5"/></svg>', "ps"));
  expect(output).toContain("colorimage");
  expect(output).toContain("ff7f7f");
});

test.each(["pdf", "ps", "eps", "svg", "png"] as const)("preserves limits and cancellation for %s", async format => {
  await expect(renderSvgDocument(red, format, { maxPixels: 1 })).rejects.toThrow();
  await expect(renderSvgDocument(red, format, { maxNodes: 1 })).rejects.toThrow();
  const reason = new Error("stop");
  await expect(renderSvgDocument(red, format, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
});

test("rejects a malformed later page before returning output", async () => {
  await expect(renderSvgDocument([red, "<bad>"], "pdf")).rejects.toThrow();
});
