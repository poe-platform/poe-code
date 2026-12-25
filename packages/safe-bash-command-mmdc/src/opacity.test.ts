import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { renderMermaidSvg } from "./index.js";

const recorded = JSON.parse(readFileSync(new URL("../testdata/opacity-mermaid-12.json", import.meta.url), "utf8")) as {
  cases: { name: string; source: string; target: string; opacity: number }[];
};

function targetOpacity(source: string, target: string): number {
  const svg = renderMermaidSvg(source).svg;
  const opening = svg.split(`<g class="${target}`)[1]!.split(">")[0]!;
  return Number(opening.split('opacity="')[1]?.split('"')[0] ?? 1);
}

for (const fixture of recorded.cases) test(`recorded Mermaid opacity: ${fixture.name}`, () => {
  assert.equal(targetOpacity(fixture.source, fixture.target), fixture.opacity);
});

test("class opacity, node overrides, and default link styles reach SVG", () => {
  assert.equal(targetOpacity("flowchart LR\nA[Alpha]:::faded\nclassDef faded opacity:0.25", "mmdc-node"), 0.25);
  assert.equal(targetOpacity("flowchart LR\nA[Alpha]:::faded\nclassDef faded opacity:0.25\nstyle A opacity:0", "mmdc-node"), 0);
  assert.equal(targetOpacity("flowchart LR\nA --> B\nlinkStyle default opacity:0.25", "mmdc-edge"), 0.25);
});

test("opacity is bounded and cannot inject SVG attributes", () => {
  for (const [value, expected] of [["-1", 0], ["2", 1], ["25%", 0.25]] as const) {
    assert.equal(targetOpacity(`flowchart LR\nA\nstyle A opacity:${value}`, "mmdc-node"), expected);
  }
  for (const value of ["NaN", "Infinity", '0.25" onload="alert(1)', ""]) {
    assert.throws(() => renderMermaidSvg(`flowchart LR\nA\nstyle A opacity:${value}`), { code: "E_SYNTAX" });
  }
  const normal = renderMermaidSvg("flowchart LR\nA[Alpha]");
  const faded = renderMermaidSvg("flowchart LR\nA[Alpha]\nstyle A opacity:0.25");
  assert.deepEqual([faded.width, faded.height], [normal.width, normal.height]);
});
