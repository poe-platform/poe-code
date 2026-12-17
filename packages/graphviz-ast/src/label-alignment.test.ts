import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

// https://graphviz.org/docs/attr-types/escString/: each terminator aligns its preceding line.
test("aligns escaped lines to the label bounds and omits a trailing empty line", () => {
  const layout = layoutGraph(parseDot(String.raw`graph { a [label="Left\lRight\rCentered\n"] }`));
  const svg = renderSvg(layout);
  const lines = [
    ...svg.matchAll(/<text[^>]*text-anchor="([^"]+)" x="([^"]+)"[^>]*>([^<]*)<\/text>/g)
  ];
  expect(lines.map((line) => [line[3], line[1]])).toEqual([
    ["Left", "start"],
    ["Right", "end"],
    ["Centered", "middle"]
  ]);
  expect(Number(lines[0]![2])).toBeLessThan(layout.nodes[0]!.x);
  expect(Number(lines[1]![2])).toBeGreaterThan(layout.nodes[0]!.x);
  expect(Number(lines[2]![2])).toBeCloseTo(layout.nodes[0]!.x, 2);
});

test("centers ordinary and node-name lines", () => {
  const svg = renderSvg(layoutGraph(parseDot(String.raw`graph { a [label="ordinary\n\N"] }`)));
  expect(svg).toContain(">ordinary</text>");
  expect(svg).toContain(">a</text>");
  expect(svg.split("<text ")).toHaveLength(3);
  expect(svg).not.toContain('text-anchor="start"');
});
