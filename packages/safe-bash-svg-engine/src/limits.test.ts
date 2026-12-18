import { expect, test } from "vitest";
import { PdfDocument } from "@poe-code/pdf-ast";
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

test.each([NaN, Infinity, -1, 1.5])("rejects invalid byte limits: %s", async limit => {
  await expect(renderSvgDocument(document(""), "pdf", { maxInputBytes: limit })).rejects.toThrow(RangeError);
  await expect(renderSvgDocument(document(""), "pdf", { maxElementBytes: limit })).rejects.toThrow(RangeError);
});

test.each(["pdf", "png"] as const)("default element bound applies before %s rendering", async format => {
  await expect(renderSvgDocument(document('<text>' + 'x'.repeat(65_537) + '</text>'), format)).rejects.toThrow("SVG element byte limit exceeded");
});

test("checks computed styles before rendering", async () => {
  await expect(renderSvgDocument(document('<path/>'), "pdf", { stylesheet: 'path { stroke-dasharray: ' + '1 '.repeat(40) + '}', maxElementBytes: 64 })).rejects.toThrow("SVG element byte limit exceeded");
});
