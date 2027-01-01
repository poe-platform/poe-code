import assert from "node:assert/strict";
import test from "node:test";
import { layoutMermaid, parseMermaid, renderMermaidSvg } from "./index.js";
import { getGlyphOutline } from "./font.js";

const drawingStyle = { fontFamily: "Gallery Ink, cursive", styleSvg: (s: string) => s };
const source = "flowchart LR\nA[WWWWiiii] -->|Review| B[Łódź]";

test("Gallery Ink layout uses the original advances for nodes and edges", () => {
  const scene = layoutMermaid(parseMermaid(source), { drawingStyle });
  const lines = [...scene.nodes.flatMap(n => n.lines), ...scene.edges.flatMap(e => e.labelPill?.lines ?? [])];
  assert.equal(lines.length, 3);
  for (const line of lines) {
    assert.equal(line.fontFamily, "gallery");
    const units = [...line.text].reduce((sum, c) => sum + getGlyphOutline(c.codePointAt(0)!, "gallery")!.advanceWidth, 0);
    assert.equal(line.width, Math.ceil(units / 1000 * line.fontSize * 100) / 100);
  }
});

test("sketch font selection stays local and respects an authored family", () => {
  const before = renderMermaidSvg(source).svg;
  assert.match(renderMermaidSvg(source, { settings: { drawingStyle } }).svg, /font-family="Gallery Ink, cursive"/);
  assert.match(renderMermaidSvg(source, { drawingStyle, theme: { fontFamily: "Georgia" } }).svg, /font-family="Georgia"/);
  assert.equal(renderMermaidSvg(source).svg, before);
});

test("dark sequence frames and section dividers retain contrast and custom borders", () => {
  const doc = parseMermaid("sequenceDiagram\nalt Ready\n A->>B: OK\nelse Timeout\n A->>A: Retry\nend");
  const scene = layoutMermaid(doc, { theme: "dark" });
  assert.equal(scene.groups[0]?.stroke, scene.theme.edge);
  const custom = layoutMermaid(doc, { theme: "dark", settings: { theme: { dark: { groupBorder: "#fef08a" } } } });
  assert.equal(custom.groups[0]?.stroke, "#fef08a");
});
