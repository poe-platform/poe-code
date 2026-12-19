import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

test("renders supplied arrow tips independently of the curve", () => {
  const graph = layoutGraph(parseDot("digraph { a -> b [dir=both] }"));
  const edge = graph.edges[0]!;
  edge.splines = [{
    points: [{ x: 30, y: 40 }, { x: 80, y: 30 }],
    markers: [
      { kind: "e", point: { x: 80, y: 20 } },
      { kind: "s", point: { x: 20, y: 40 } }
    ]
  }];
  const svg = renderSvg(graph);
  expect(svg).toContain('points="80,20 76,30 84,30"');
  expect(svg).toContain('points="20,40 30,44 30,36"');
  expect(svg).toContain(`d="${edge.path}"`);
  expect(() => renderSvg(graph, 100)).toThrow("output byte limit");
  edge.attributes.dir = "none";
  expect(renderSvg(graph)).not.toContain('class="arrow');
});
