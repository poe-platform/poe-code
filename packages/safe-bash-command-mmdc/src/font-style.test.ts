import assert from "node:assert/strict";
import { test } from "node:test";
import { renderMermaidSvg } from "./index.js";

// Recorded with Mermaid 12.2.0 in Chrome 155: authored node label is italic;
// the neighboring fill control remains rgb(18, 52, 86). No reference runtime needed.
const reference = [
  ["flowchart LR\nA[Alpha]\nstyle A font-style:italic", "italic"],
  ["flowchart LR\nA[Alpha]\nstyle A fill:#123456", "normal"]
] as const;

for (const [source, expected] of reference) test(`recorded font-style: ${source}`, () => {
  const { svg } = renderMermaidSvg(source);
  const label = svg.match(/<text\b[^>]*>Alpha<\/text>/)![0];
  assert.equal(label.match(/font-style="([^"]*)"/)?.[1] ?? "normal", expected);
  if (expected === "normal") assert.ok(svg.includes('fill="#123456"'));
});

for (const declaration of [
  "classDef emphasis font-style:italic\nclass A emphasis",
  "classDef default font-style:italic",
  "style A font-style:italic\nstyle A fill:#123456",
  "classDef emphasis font-style:normal\nclass A emphasis\nstyle A font-style:italic"
]) test(`font style survives resolution: ${declaration}`, () => {
  const { svg } = renderMermaidSvg(`flowchart LR\nA[Alpha]\n${declaration}`);
  assert.match(svg, /<text\b[^>]*font-style="italic"[^>]*>Alpha<\/text>/);
});

test("normal overrides italic and link styles reach only their labels", () => {
  const { svg } = renderMermaidSvg("flowchart LR\nA[Alpha] -->|edge| B[Beta]\nclassDef default font-style:italic\nstyle A font-style:normal\nlinkStyle default font-style:italic\nlinkStyle 0 color:#123456");
  for (const [label, style] of [["Alpha", "normal"], ["Beta", "italic"], ["edge", "italic"]]) {
    const text = svg.match(new RegExp(`<text\\b[^>]*>${label}</text>`))![0];
    assert.equal(text.match(/font-style="([^"]*)"/)?.[1] ?? "normal", style);
  }
});

test("font style retains escaping and output limits", () => {
  const source = 'flowchart LR\nA["Alpha & Beta"]\nstyle A font-style:italic';
  assert.ok(renderMermaidSvg(source).svg.includes('>Alpha &amp; Beta</text>'));
  assert.throws(() => renderMermaidSvg(source, { limits: { maxOutputBytes: 16 } }), /limit/i);
  assert.throws(() => renderMermaidSvg('flowchart LR\nA[Alpha]\nstyle A font-style:italic" onload="evil'), /Invalid font style/);
});
