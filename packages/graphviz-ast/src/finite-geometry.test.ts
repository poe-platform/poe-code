import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

test.each([
  'a [width="1e308"]',
  'a [height="1e308"]',
  'a [margin="1e308"]',
  'a [fontsize="1e308", label="WWWW"]',
  'a [fontsize="1e308", label="a\\nb"]',
  'margin="1e308"; a',
  'pad="1e308"; a',
  'nodesep="1e308"; a; b',
  'ranksep="1e308"; a -> b',
  'ratio="1e308"; a',
  'node [width="1e306"]; a; b; c',
  'margin="1e306"; pad="1e306"; a',
  'subgraph cluster_a { margin="1e308"; a }',
  'a -> b [fontsize="1e308", label="WWWW"]',
  'fontsize="1e308"; label="WWWW"; a',
  'a [label=<<table cellpadding="1e308"><tr><td>a</td></tr></table>>]',
  'a [label=<<font point-size="1e308">WWWW</font>>]'
])("rejects nonfinite layout before returning geometry: %s", (body) => {
  expect(() => layoutGraph(parseDot(`digraph { ${body} }`))).toThrow(RangeError);
});

test.each([
  'dpi="1e308"; a',
  'size="1e308,1e308!"; a',
  'a -> b [arrowsize="1e308"]',
  'a [shape=polygon, orientation="1e308"]'
])("rejects nonfinite drawing before returning SVG: %s", (body) => {
  expect(() => renderSvg(layoutGraph(parseDot(`digraph { ${body} }`)))).toThrow(RangeError);
});

test.each([
  ['a [width="1e304"]', 'width="7.2e+305pt"'],
  ['a [fixedsize=true, fontsize="1e306"]', 'font-size="1e+306"'],
  ['a [penwidth="1e308"]', 'stroke-width="1e+308"'],
  ['a -> b [penwidth="1e308"]', 'stroke-width="1e+308"']
])("preserves finite large SVG values without rounding overflow: %s", (body, attribute) => {
  const svg = renderSvg(layoutGraph(parseDot(`digraph { ${body} }`)));
  expect(svg).toContain(attribute);
  expect(svg).not.toContain("Infinity");
  expect(svg).not.toContain("NaN");
});
