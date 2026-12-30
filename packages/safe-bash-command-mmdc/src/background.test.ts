import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, renderPdfPageToBitmap } from "@poe-code/pdf-ast";
import { decodePngToRgba, renderMermaidPdf, renderMermaidPng, renderMermaidSvg } from "./index.js";

const source = "flowchart TB\nA[Draft] --> B[Ready]\n";
const viewports = [
  { name: "natural", options: {}, width: 152, height: 216, svgBounds: [0, 0, 152, 216] },
  { name: "wide", options: { width: 420, height: 260 }, width: 420, height: 260, svgBounds: [-98.46153846153845, 0, 348.9230769230769, 216] },
  { name: "tall", options: { width: 220, height: 600 }, width: 220, height: 600, svgBounds: [0, -99.27272727272728, 152, 414.54545454545456] }
];

for (const { name, options, width, height, svgBounds } of viewports) {
  it(`covers the ${name} SVG viewport without changing diagram geometry`, () => {
    const svg = renderMermaidSvg(source, { ...options, backgroundColor: "#123456" }).svg;
    const transparent = renderMermaidSvg(source, { ...options, backgroundColor: "transparent" }).svg;
    assert.ok(svg.includes('viewBox="0 0 152 216"'));
    const background = svg.match(/<rect\b[^>]*fill="#123456"[^>]*\/>/)?.[0];
    assert.ok(background);
    const bounds = ["x", "y", "width", "height"].map(key => Number(background.match(new RegExp(`\\b${key}="([^"]+)"`))?.[1] ?? 0));
    for (let i = 0; i < bounds.length; i++) assert.ok(Math.abs(bounds[i]! - svgBounds[i]!) < 1e-9, `${name}: ${bounds}`);
    assert.equal(svg.replace(background + "\n", ""), transparent);
  });

  for (const [backgroundColor, rgba] of [
    ["#123456", [18, 52, 86, 255]],
    ["transparent", [0, 0, 0, 0]],
    ["rgba(18,52,86,0.5)", [18, 52, 86, 128]]
  ] as const) {
    it(`fills all ${name} PDF and PNG corners with ${backgroundColor}`, () => {
      const settings = { ...options, backgroundColor, pdfFit: true };
      const pdf = renderMermaidPdf(source, settings).pdf;
      const document = PdfDocument.load(pdf);
      assert.equal(document.pageCount, 1);
      const page = document.getPage(0);
      assert.deepEqual(page.getSize(), { width: width * 0.75, height: height * 0.75 });
      assert.equal(page.getDisplayList().images.length, 0);
      assert.match(page.extractText(), /Draft/);
      assert.match(page.extractText(), /Ready/);
      const bitmap = renderPdfPageToBitmap(pdf, 0, { dpi: 96, transparent: true });
      const png = decodePngToRgba(renderMermaidPng(source, settings).png);
      for (const image of [bitmap, { ...png, data: png.rgba }]) {
        assert.equal(image.width, width);
        assert.equal(image.height, height);
        for (const [x, y] of [[2, 2], [width - 3, 2], [2, height - 3], [width - 3, height - 3]]) {
          const offset = (y! * width + x!) * 4;
          assert.deepEqual([...image.data.subarray(offset, offset + 4)], rgba, `${x},${y}`);
        }
      }
    });
  }
}
