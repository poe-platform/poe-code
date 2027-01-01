import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { layoutMermaid, parseMermaid, renderMermaidPdf } from "./index.js";
import { rasterizeScene } from "./raster.js";

const drawingStyle = { fontFamily: "Gallery Ink, cursive", styleSvg: (s: string) => s };
const source = "flowchart LR\nA[Gallery α]";

it("rasterizes the Gallery Ink A at its native proportions", () => {
  const scene = layoutMermaid(parseMermaid(source), { drawingStyle });
  const box = { x: 0, y: 0, width: 100, height: 100 };
  const line = scene.nodes[0]!.lines[0]!;
  assert.equal(line.fontFamily, "gallery");
  const { rgba } = rasterizeScene({
    ...scene, ...box, viewBox: box, nodes: [],
    notes: [{ ...box, id: "a", rx: 0, fill: "#fff", stroke: "#fff", shadow: false,
      lines: [{ ...line, text: "A", x: 10, y: 80, align: "left", color: "#000", fontSize: 100 }] }]
  }, { scale: 1 });
  // Gallery Ink A spans x=40..741 and y=-3..703 in a 1000-unit em.
  const ink = [];
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i]! < 255) ink.push(i / 4);
  const xs = ink.map(i => i % 100);
  const ys = ink.map(i => Math.floor(i / 100));
  assert.deepEqual([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], [14, 83, 9, 80]);
});

it("embeds Gallery Ink and keeps fallback glyphs selectable in PDF", () => {
  const { pdf } = renderMermaidPdf(source, { drawingStyle, pdfFit: true });
  const data = Buffer.from(pdf).toString("latin1");
  assert.ok(data.includes("/GalleryInk-Regular"));
  assert.ok(data.includes("/ui-regular"));
  assert.ok(PdfDocument.load(pdf).getPage(0).extractText().includes("Gallery α"));
});
