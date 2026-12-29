import { expect, test } from "vitest";
import { PdfDocument, decodePng } from "@poe-code/pdf-ast";
import { renderSvgDocument } from "./index.js";

const document = (body: string) => `<svg width="8" height="8">${body}</svg>`;

test.each([
  '<path d="M0 0' + 'L1 1'.repeat(20) + '"/>',
  '<text>' + 'x'.repeat(65) + '</text>',
  '<path d="M0 0" transform="' + 'translate(0) '.repeat(8) + '"/>',
])("bounds single-element work before rendering", async body => {
  await expect(renderSvgDocument(document(body), "pdf", { maxElementBytes: 64 })).rejects.toThrow("SVG element byte limit exceeded");
});

test("bounds UTF-8 input across pages and user CSS", async () => {
  const source = document('<text>é</text>');
  const bytes = new TextEncoder().encode(source).length;
  await expect(renderSvgDocument(source, "pdf", { maxInputBytes: bytes - 1 })).rejects.toThrow("SVG input byte limit exceeded");
  await expect(renderSvgDocument([source, source], "pdf", { maxInputBytes: bytes * 2 - 1 })).rejects.toThrow("SVG input byte limit exceeded");
  await expect(renderSvgDocument(source, "pdf", { stylesheet: "text{fill:red}", maxInputBytes: bytes })).rejects.toThrow("SVG input byte limit exceeded");
  const pdf = PdfDocument.load(await renderSvgDocument(source, "pdf", { maxInputBytes: bytes }));
  expect(pdf.getPage(0).extractPage().blocks.flatMap(block => block.lines).map(line => line.text).join(" ")).toBe("é");
});

test("counts decoded attributes and text together, including CDATA", async () => {
  await expect(renderSvgDocument(document('<text id="abc">é<![CDATA[é]]></text>'), "pdf", { maxElementBytes: 6 })).rejects.toThrow("SVG element byte limit exceeded");
});

test.each([NaN, -Infinity, -1, 1.5])("rejects invalid byte limits: %s", async limit => {
  await expect(renderSvgDocument(document(""), "pdf", { maxInputBytes: limit })).rejects.toThrow(RangeError);
  await expect(renderSvgDocument(document(""), "pdf", { maxElementBytes: limit })).rejects.toThrow(RangeError);
});

test.each([undefined, Infinity])("renders deep artwork with long elements when limits are %s", async limit => {
  const source = document('<g>'.repeat(130) + '<path fill="red" opacity="0.5" d="M0 0H8V8H0Z' + ' '.repeat(65_537) + '"/>' + '</g>'.repeat(130));
  const options = limit === undefined ? {} : { maxInputBytes: limit, maxElementBytes: limit, maxNodes: limit, maxPixels: limit };
  const image = decodePng(await renderSvgDocument(source, "png", options));
  expect([image.width, image.height, ...image.data.slice(0, 4)]).toEqual([8, 8, 255, 0, 0, 128]);
});

test.each([undefined, Infinity])("allows inputs, node counts and vector pages beyond the former defaults with %s", async limit => {
  const source = '<svg width="5000" height="5000"><!--' + ' '.repeat(4 * 1024 * 1024) + '--><defs>' + '<g/>'.repeat(10_001) + '</defs><rect width="5000" height="5000" fill="red"/></svg>';
  const options = limit === undefined ? {} : { maxInputBytes: limit, maxElementBytes: limit, maxNodes: limit, maxPixels: limit };
  const pdf = PdfDocument.load(await renderSvgDocument(source, "pdf", options));
  expect([pdf.getPage(0).width, pdf.getPage(0).height]).toEqual([3750, 3750]);
});

test.each([{ maxNodes: 1 }, { maxPixels: 1 }])("retains caller limits %j", async options => {
  await expect(renderSvgDocument(document('<rect width="8" height="8"/>'), "png", options)).rejects.toThrow(/limit/);
});

test("checks computed styles before rendering", async () => {
  await expect(renderSvgDocument(document('<path/>'), "pdf", { stylesheet: 'path { stroke-dasharray: ' + '1 '.repeat(40) + '}', maxElementBytes: 64 })).rejects.toThrow("SVG element byte limit exceeded");
});
