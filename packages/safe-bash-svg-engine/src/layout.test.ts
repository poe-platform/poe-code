import { expect, test } from "vitest";
import { decodePng, PdfDocument } from "@poe-code/pdf-ast";
import { renderSvgDocument, type SvgRenderOptions } from "./index.js";

const drawing = '<svg width="8" height="4"><rect width="8" height="4" fill="red"/></svg>';
// rsvg-convert 2.54 sizing contract; compact dimensions also recorded with 2.58.0.
test.each<[SvgRenderOptions, number, number]>([
  [{}, 8, 4], [{ width: "20" }, 20, 10], [{ height: "12" }, 24, 12],
  [{ width: "20", height: "20" }, 20, 20],
  [{ width: "20", height: "20", keepAspectRatio: true }, 20, 10],
  [{ zoom: 2.5 }, 20, 10], [{ xZoom: 2, yZoom: 3 }, 16, 12],
  [{ xZoom: 2, yZoom: 3, keepAspectRatio: true }, 16, 12],
  [{ xZoom: 2, yZoom: 3, keepAspectRatio: true, width: "10" }, 10, 8],
  [{ zoom: 2, width: "30", height: "30" }, 16, 8],
  [{ zoom: 2, width: "10", height: "30" }, 10, 30],
  [{ zoom: 2, width: "10", height: "30", keepAspectRatio: true }, 10, 5],
  [{ dpiX: 192, dpiY: 144 }, 8, 4],
  [{ width: "9.5", height: "7.4" }, 10, 8],
])("sizes a drawing with %j", async (options, width, height) => {
  const image = decodePng(await renderSvgDocument(drawing, "png", options));
  expect([image.width, image.height]).toEqual([width, height]);
  expect([...image.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
});

test("DPI resolves physical units on each axis and keeps PDF dimensions physical", async () => {
  const source = '<svg width="1in" height="1in"><rect width="1in" height="1in" fill="blue"/></svg>';
  const options = { dpiX: 24, dpiY: 36 };
  const image = decodePng(await renderSvgDocument(source, "png", options));
  expect([image.width, image.height]).toEqual([24, 36]);
  expect([...image.data.slice(-4)]).toEqual([0, 0, 255, 255]);
  expect(PdfDocument.load(await renderSvgDocument(source, "pdf", options)).getPage(0).getSize()).toEqual({ width: 72, height: 72 });
  expect(PdfDocument.load(await renderSvgDocument(drawing, "pdf", options)).getPage(0).getSize()).toEqual({ width: 24, height: 8 });
});

test.each(['', 'width="100%" height="50%"'])("uses viewBox dimensions for %s", async attributes => {
  const image = decodePng(await renderSvgDocument(`<svg ${attributes} viewBox="10 20 8 4"><rect x="10" y="20" width="8" height="4" fill="red"/></svg>`, "png"));
  expect([image.width, image.height]).toEqual([8, 4]);
  expect([...image.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
});

test("measures and translates graphical extents including group transforms", async () => {
  const image = decodePng(await renderSvgDocument('<svg><g transform="translate(-30 20) scale(2)"><rect x="10" y="5" width="8" height="4" fill="red"/></g></svg>', "png"));
  expect([image.width, image.height]).toEqual([16, 8]);
  expect([...image.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
  expect([...image.data.slice(-4)]).toEqual([255, 0, 0, 255]);
});

test("measures both axes when only one root dimension is specified", async () => {
  const image = decodePng(await renderSvgDocument('<svg width="100"><rect x="10" y="20" width="8" height="4" fill="red"/></svg>', "png"));
  expect([image.width, image.height]).toEqual([8, 4]);
  expect([...image.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
});

test("measures actual cubic extrema instead of the control polygon", async () => {
  const image = decodePng(await renderSvgDocument('<svg><path d="M10 20C10 60 50 60 50 20Z" fill="red"/></svg>', "png"));
  expect([image.width, image.height]).toEqual([40, 30]);
});

test.each([
  ['none', [255, 0, 0, 255], [255, 0, 0, 255]],
  ['xMinYMin meet', [255, 0, 0, 255], [0, 0, 0, 0]],
  ['xMaxYMax meet', [0, 0, 0, 0], [255, 0, 0, 255]],
  ['xMidYMid slice', [255, 0, 0, 255], [255, 0, 0, 255]],
])("respects preserveAspectRatio=%s", async (aspect, first, last) => {
  const image = decodePng(await renderSvgDocument(`<svg width="8" height="8" viewBox="0 0 8 4" preserveAspectRatio="${aspect}"><rect width="8" height="4" fill="red"/></svg>`, "png"));
  expect([...image.data.slice(0, 4)]).toEqual(first);
  expect([...image.data.slice(-4)]).toEqual(last);
});

test("page dimensions, margins and translucent background apply to PNG and PDF", async () => {
  const options = { pageWidth: "12", pageHeight: "10", left: "2", top: "3", backgroundColor: "#0000ff80" };
  const bytes = await renderSvgDocument(drawing, "png", options);
  const image = decodePng(bytes);
  expect([image.width, image.height]).toEqual([12, 10]);
  expect([...image.data.slice(0, 4)]).toEqual([0, 0, 255, 128]);
  const offset = (3 * 12 + 2) * 4;
  expect([...image.data.slice(offset, offset + 4)]).toEqual([255, 0, 0, 255]);
  const page = PdfDocument.load(await renderSvgDocument(drawing, "pdf", options)).getPage(0);
  expect(page.getSize()).toEqual({ width: 9, height: 7.5 });
  expect(page.evaluateDisplayList().paths[0]?.fillAlpha).toBeCloseTo(128 / 255, 5);
});

test.each<SvgRenderOptions>([
  { width: "0" }, { height: "-1" }, { width: "1e309" }, { dpiX: 0 }, { yZoom: NaN },
  { pageWidth: "10" }, { pageHeight: "10" }, { width: "50%" }, { zoom: 2, xZoom: 2 },
  { width: "100", height: "100", maxPixels: 99 }, { pageWidth: "100", pageHeight: "100", maxPixels: 99 },
])("rejects invalid sizing and bounds %j", async options => {
  await expect(renderSvgDocument(drawing, "png", options)).rejects.toThrow();
});
