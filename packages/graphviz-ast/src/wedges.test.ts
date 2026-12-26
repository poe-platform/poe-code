import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";
import { parseXml, type Element } from "./xml.js";

function elements(element: Element): Element[] {
  return [element, ...element.children.flatMap(child => typeof child === "string" ? [] : elements(child))];
}

// Recorded Graphviz 16.1.3 semantics: start at the right, proceed counterclockwise,
// share unspecified weights, and give any leftover to the final color.
test.each([
  ["red:blue", ["#ff0000", "#0000ff"]],
  ["red;0.25:blue", ["#ff0000", "#0000ff"]],
  ["red;0.2:blue", ["#ff0000", "#0000ff"]],
  ["red;0.2:green:blue", ["#ff0000", "#00ff00", "#0000ff"]],
  ["red;0.2:blue;0.3", ["#ff0000", "#0000ff"]],
  ["red;0:blue", ["#ff0000", "#0000ff"]],
  ["red;1:blue", ["#ff0000"]]
])("renders ellipse wedges for %s", (fillcolor, colors) => {
  const layout = layoutGraph(parseDot(`digraph {a[shape=ellipse,label="Label",fixedsize=true,width=1,height=.5,style="filled,wedged",fillcolor="${fillcolor}",color=purple,penwidth=3]}`));
  const all = elements(parseXml(renderSvg(layout)));
  const paths = all.filter(e => e.name === "path");
  expect(paths.map(e => e.attributes.fill)).toEqual(colors);
  expect(paths.every(e => e.attributes.stroke === "#a020f0" && e.attributes["stroke-width"] === "0.5")).toBe(true);
  const outline = all.find(e => e.name === "ellipse")!;
  expect(outline.attributes).toMatchObject({ fill: "none", stroke: "#a020f0", "stroke-width": "3", rx: "36", ry: "18" });
  expect(all.find(e => e.name === "text")?.children).toEqual(["Label"]);
  const { x, y } = layout.nodes[0]!;
  if (fillcolor === "red;0.25:blue") {
    const start = paths[0]!.attributes.d!.split("L")[1]!.split("C")[0]!.split(",").map(Number);
    const end = paths[0]!.attributes.d!.split(" ").at(-1)!.slice(0, -1).split(",").map(Number);
    expect(start[0]).toBeCloseTo(x + 36, 3);
    expect(start[1]).toBeCloseTo(y, 3);
    expect(end[0]).toBeCloseTo(x, 3);
    expect(end[1]).toBeCloseTo(y - 18, 3);
  }
  if (fillcolor === "red;0.2:blue") {
    const end = paths[0]!.attributes.d!.split(" ").at(-1)!.slice(0, -1).split(",").map(Number);
    // Recorded reference endpoint relative to the center: (5.77, -17.77).
    expect(end[0]! - x).toBeCloseTo(5.77, 2);
    expect(end[1]! - y).toBeCloseTo(-17.77, 2);
  }
});

test.each(["ellipse", "oval", "circle", "doublecircle"])("supports wedged %s without filled", shape => {
  const all = elements(parseXml(renderSvg(layoutGraph(parseDot(`graph {a[shape=${shape},style=wedged,fillcolor="red:blue"]}`)))));
  expect(all.filter(e => e.name === "path").map(e => e.attributes.fill)).toEqual(["#ff0000", "#0000ff"]);
  expect(all.filter(e => e.name === "ellipse").every(e => e.attributes.fill === "none")).toBe(true);
  const inner = all.filter(e => e.name === "ellipse").sort((a, b) => Number(a.attributes.rx) - Number(b.attributes.rx))[0]!;
  const start = all.find(e => e.name === "path")!.attributes.d!.split("L")[1]!.split("C")[0]!.split(",").map(Number);
  expect(start[0]).toBeCloseTo(Number(inner.attributes.cx) + Number(inner.attributes.rx), 3);
});
