import assert from "node:assert/strict";
import { test } from "node:test";
import reference from "../testdata/stroke-opacity-mermaid-12.json" with { type: "json" };
import { renderMermaidPng, renderMermaidSvg } from "./index.js";

function strokeOpacity(source: string, target = "node"): number {
  const svg = renderMermaidSvg(source).svg;
  const shape = svg.split(`class="mmdc-${target}`)[1]!.split('stroke="')[1]!.split(">")[0]!;
  return Number(shape.split('stroke-opacity="')[1]?.split('"')[0] ?? 1);
}

for (const fixture of reference.cases) test(`Mermaid 12 stroke opacity: ${fixture.name}`, () => {
  assert.equal(strokeOpacity(fixture.source), fixture.opacity);
});

test("stroke opacity follows class, node, and link style precedence", () => {
  assert.equal(strokeOpacity("flowchart LR\nA:::faded\nclassDef faded stroke-opacity:0.25"), 0.25);
  assert.equal(strokeOpacity("flowchart LR\nA:::faded\nclassDef faded stroke-opacity:0.25\nstyle A stroke-opacity:0"), 0);
  assert.equal(strokeOpacity("flowchart LR\nA --> B\nlinkStyle default stroke-opacity:0.25", "edge"), 0.25);
  assert.equal(strokeOpacity("flowchart LR\nA --> B\nlinkStyle default stroke-opacity:0.25\nlinkStyle 0 stroke-opacity:0", "edge"), 0);
});

test("stroke opacity accepts percentages, clamps finite values, and rejects injection", () => {
  for (const [value, expected] of [["25%", 0.25], ["-1", 0], ["2", 1]] as const) {
    assert.equal(strokeOpacity(`flowchart LR\nA\nstyle A stroke-opacity:${value}`), expected);
  }
  for (const value of ["", "NaN", "Infinity", '0.25" onload="alert(1)']) {
    assert.throws(() => renderMermaidSvg(`flowchart LR\nA\nstyle A stroke-opacity:${value}`), { code: "E_SYNTAX" });
  }
  const normal = renderMermaidSvg(reference.cases[1]!.source);
  const faded = renderMermaidSvg(reference.cases[0]!.source);
  assert.deepEqual([faded.width, faded.height], [normal.width, normal.height]);
  assert.throws(() => renderMermaidSvg(reference.cases[0]!.source, { limits: { maxOutputBytes: 100 } }));
});

test("raster stroke opacity multiplies color alpha without fading the fill or label", () => {
  for (const source of ["flowchart LR\nA[Alpha]\nstyle A", "flowchart LR\nA --- B\nlinkStyle 0"]) {
    const faded = renderMermaidPng(`${source} stroke:rgba(255,0,0,0.8),stroke-opacity:0.25`).png;
    const alpha = renderMermaidPng(`${source} stroke:rgba(255,0,0,0.2)`).png;
    const solid = renderMermaidPng(`${source} stroke:rgba(255,0,0,0.8)`).png;
    assert.deepEqual(faded, alpha);
    assert.notDeepEqual(faded, solid);
  }
});
