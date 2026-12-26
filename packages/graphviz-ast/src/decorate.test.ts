import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";
import { parseXml, type Element } from "./xml.js";

function elements(element: Element): Element[] {
  return [element, ...element.children.flatMap(child => typeof child === "string" ? [] : elements(child))];
}

// Graphviz decorate: underline the label and connect it to the edge.
test.each(["TB", "BT", "LR", "RL"])("decorates a label without changing its %s route or text", rankdir => {
  const source = `digraph { rankdir=${rankdir}; a -> b [label="X",decorate=true] }`;
  const graph = layoutGraph(parseDot(source));
  const plain = layoutGraph(parseDot(source.replace("decorate=true", "decorate=false")));
  const svg = elements(parseXml(renderSvg(graph)));
  const original = elements(parseXml(renderSvg(plain)));
  const connector = svg.find(e => e.name === "polyline")!;
  expect(connector).toBeDefined();
  expect(svg.filter(e => e.name === "text")).toEqual(original.filter(e => e.name === "text"));
  expect(graph.edges[0]!.path).toBe(plain.edges[0]!.path);
  expect(svg.filter(e => e.name === "path")).toEqual(original.filter(e => e.name === "path"));
  const points = connector.attributes.points!.split(" ").map(p => p.split(",").map(Number));
  expect(points).toHaveLength(3);
  for (const [x, y] of points) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(graph.width + 0.001);
    expect(y).toBeLessThanOrEqual(graph.height + 0.001);
  }
  const label = svg.find(e => e.name === "text" && e.children[0] === "X")!;
  const [right, left] = points;
  expect(right![1]).toBe(left![1]);
  expect((right![0]! + left![0]!) / 2).toBeCloseTo(Number(label.attributes.x), 2);
  expect(right![0]! - left![0]!).toBeCloseTo(Number(label.attributes.textLength), 2);
  expect(left![1]).toBeGreaterThan(Number(label.attributes.y));
});

test.each(['decorate=false,label=X', 'decorate=true', 'decorate=true,label=""', 'decorate=true,label=X,style=invis'])(
  "omits decoration for %s", attributes => {
    expect(renderSvg(layoutGraph(parseDot(`digraph { a -> b [${attributes}] }`)))).not.toContain("<polyline");
  }
);

test("keeps multiline alignment, HTML labels, and edge color", () => {
  for (const label of ['"long line\\lX\\r"', '<<TABLE><TR><TD>X</TD></TR></TABLE>>']) {
    const source = `digraph { a -> a [label=${label},decorate=true,color=red] }`;
    const svg = elements(parseXml(renderSvg(layoutGraph(parseDot(source)))));
    const plain = elements(parseXml(renderSvg(layoutGraph(parseDot(source.replace("true", "false"))))));
    expect(svg.filter(e => e.name === "text")).toEqual(plain.filter(e => e.name === "text"));
    expect(svg.find(e => e.name === "polyline")?.attributes).toMatchObject({ fill: "none", stroke: "#ff0000" });
  }
});

test("charges decoration against the SVG output byte limit", () => {
  const graph = layoutGraph(parseDot('digraph { a -> b [label="🦋",decorate=true] }'));
  const svg = renderSvg(graph);
  const bytes = new TextEncoder().encode(svg).length;
  expect(renderSvg(graph, bytes)).toBe(svg);
  expect(() => renderSvg(graph, bytes - 1)).toThrow("output byte limit exceeded");
});

test.each(["line", "polyline", "ortho", "spline"])("connects to the rendered %s edge inside the canvas", splines => {
  const graph = layoutGraph(parseDot(`digraph { splines=${splines}; a -> b [label=X,decorate=true] }`));
  const connector = elements(parseXml(renderSvg(graph))).find(e => e.name === "polyline")!;
  const [x, y] = connector.attributes.points!.split(" ").at(-1)!.split(",").map(Number);
  // This fixture routes vertically, so the connector must reach the route's x.
  expect(x).toBeCloseTo(graph.edges[0]!.points[0]!.x, 2);
  expect(y).toBeGreaterThanOrEqual(graph.edges[0]!.points[0]!.y - 0.001);
  expect(y).toBeLessThanOrEqual(graph.edges[0]!.points.at(-1)!.y + 0.001);
});

test("omits decoration when the edge has no rendered route", () => {
  expect(renderSvg(layoutGraph(parseDot('digraph { splines=none; a -> b [label=X,decorate=true] }')))).not.toContain("<polyline");
});

test("attaches to the cubic itself instead of its control polygon", () => {
  const graph = layoutGraph(parseDot('digraph { a -> b [label=X,decorate=true] }'));
  const edge = graph.edges[0]!;
  edge.path = "M0,50C0,0 100,0 100,50";
  edge.points = [{ x: 0, y: 50 }, { x: 100, y: 50 }];
  const text = elements(parseXml(renderSvg(graph))).find(e => e.name === "text" && e.children[0] === "X")!;
  edge.label = { x: 50 + Number(text.attributes.textLength) / 2, y: -8.4 };
  const connector = elements(parseXml(renderSvg(graph))).find(e => e.name === "polyline")!;
  expect(connector.attributes.points!.split(" ").at(-1)).toBe("50,12.5");
});
