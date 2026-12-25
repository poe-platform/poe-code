import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { layoutMermaid, parseMermaid, renderMermaidSvg } from "./index.js";
import { measureLineWidth } from "./text.js";

const reference = JSON.parse(readFileSync(new URL('../testdata/font-weight.json', import.meta.url), 'utf8')) as {
  cases: { name: string; source: string; weight: number; strokeWidth?: number }[];
};
for (const row of reference.cases) test(`recorded Mermaid CSS: ${row.name}`, () => {
  const svg = renderMermaidSvg(row.source).svg;
  assert.ok(svg.includes(`font-weight="${row.weight}"`), svg);
  if (row.strokeWidth) assert.ok(svg.includes(`stroke-width="${row.strokeWidth}"`));
});

for (const declaration of [
  'style A font-weight:900',
  'style A font-size:30px,font-weight:900',
  'classDef heavy font-weight:900\nclass A heavy',
  'classDef default font-weight:900',
  'classDef heavy font-weight:bold\nclass A heavy\nstyle A font-weight:900',
]) test(`authored node weight measures and renders: ${declaration}`, () => {
  const source = `flowchart LR\nA[Wide & heavy label]\n${declaration}`;
  const scene = layoutMermaid(parseMermaid(source));
  const node = scene.nodes[0]!;
  for (const line of node.lines) {
    assert.equal(line.width, measureLineWidth(line.text, line.fontSize, 'ui', 700));
    assert.ok(line.width <= node.width);
  }
  const svg = renderMermaidSvg(source).svg;
  assert.ok(svg.includes('font-weight="900"'));
  assert.ok(svg.includes('&amp;'));
});

for (const target of ['0', 'default']) test(`linkStyle ${target} measures and renders edge label weight`, () => {
  const source = `flowchart LR\nA -->|Wide heavy label| B\nlinkStyle ${target} font-size:24px,font-weight:900`;
  const pill = layoutMermaid(parseMermaid(source)).edges[0]!.labelPill!;
  for (const line of pill.lines) {
    assert.equal(line.width, measureLineWidth(line.text, line.fontSize, 'ui', 700));
    assert.ok(line.width < pill.width);
  }
  const svg = renderMermaidSvg(source).svg;
  assert.ok(svg.includes('font-weight="900"'));
});

for (const [value, expected] of [['normal', 400], ['bold', 700], ['500', 500], ['600', 600], ['650.5', 650.5], ['1', 1], ['1000', 1000]] as const) {
  test(`preserves CSS weight ${value}`, () => {
    assert.ok(renderMermaidSvg(`flowchart LR\nA[Alpha]\nstyle A font-weight:${value}`).svg.includes(`font-weight="${expected}"`));
  });
}
for (const value of ['0x384', '0', '1001', '-1', 'Infinity', 'NaN', '900px', '900" onload="bad']) {
  test(`rejects invalid font weight ${value}`, () => {
    assert.throws(() => renderMermaidSvg(`flowchart LR\nA[Alpha]\nstyle A font-weight:${value}`), { code: "E_SYNTAX" });
  });
}
