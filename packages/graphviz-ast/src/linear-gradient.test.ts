import { expect, test } from "vitest";
import { layoutGraph, parseDot } from "./index.js";
import { renderSvg } from "./svg.js";
import { parseXml, type Element } from "./xml.js";

function elements(element: Element): Element[] {
  return [element, ...element.children.flatMap(child => typeof child === "string" ? [] : elements(child))];
}

// Graphviz 16.1.3: first color starts at the left (0 degrees), bottom (90),
// right (180), or top (270). SVG has a downward-positive y axis.
test.each([0, 45, 90, 180, 270])("renders a two-color fill at %s degrees", angle => {
  const graph = layoutGraph(parseDot(`digraph { a [shape=box,style=filled,fillcolor="red:blue",gradientangle=${angle},label=""] }`));
  const svg = elements(parseXml(renderSvg(graph)));
  const gradient = svg.find(e => e.name === "linearGradient")!;
  expect(gradient).toBeDefined();
  expect(gradient.attributes.gradientUnits).toBe("userSpaceOnUse");
  const node = graph.nodes[0]!;
  const dx = node.width / 2 * Math.cos(angle * Math.PI / 180);
  const dy = node.height / 2 * Math.sin(angle * Math.PI / 180);
  for (const [key, value] of Object.entries({ x1: node.x - dx, y1: node.y + dy, x2: node.x + dx, y2: node.y - dy })) {
    expect(Number(gradient.attributes[key])).toBeCloseTo(value, 2);
  }
  expect(svg.find(e => e.attributes.class === "node")?.children.filter(child => typeof child !== "string").find(e => e.name === "rect")?.attributes.fill).toBe(`url(#${gradient.attributes.id})`);
  expect(svg.filter(e => e.name === "stop").map(e => e.attributes)).toEqual([
    { offset: "0", "stop-color": "#ff0000" }, { offset: "1", "stop-color": "#0000ff" }
  ]);
});

test("uses distinct gradient IDs and keeps solid and unfilled nodes unchanged", () => {
  const svg = renderSvg(layoutGraph(parseDot('digraph { node[shape=box]; a[style=filled,fillcolor="red:blue"]; b[style=filled,fillcolor="blue:red"]; c[style=filled,fillcolor=gold]; d[style=solid,fillcolor="red:blue"] }')));
  const all = elements(parseXml(svg));
  const ids = all.filter(e => e.name === "linearGradient").map(e => e.attributes.id);
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
  expect(all.filter(e => e.attributes.class === "node").flatMap(e => elements(e).filter(child => child.name === "rect")).map(e => e.attributes.fill)).toEqual([
    ...ids.map(id => `url(#${id})`), "#ffd700", "none"
  ]);
});

test("bounds stop parsing to two colors and includes definitions in the output limit", () => {
  const graph = layoutGraph(parseDot(`digraph { a[style=filled,fillcolor="red:blue${":green".repeat(1000)}"] }`));
  const svg = renderSvg(graph);
  expect(elements(parseXml(svg)).filter(e => e.name === "stop")).toHaveLength(2);
  const bytes = new TextEncoder().encode(svg).length;
  expect(renderSvg(graph, bytes)).toBe(svg);
  expect(() => renderSvg(graph, bytes - 1)).toThrow("output byte limit exceeded");
});
