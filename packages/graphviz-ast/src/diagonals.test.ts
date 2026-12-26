import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";
import { parseXml, type Element } from "./xml.js";

function elements(element: Element): Element[] {
  return [element, ...element.children.flatMap(child => typeof child === "string" ? [] : elements(child))];
}

// Recorded Graphviz 16.1.3 geometry: box cuts are 12pt; ellipse chords
// lie at +/- 3/4 of the vertical radius and meet the ellipse outline.
test.each(["box", "rect", "rectangle", "ellipse", "oval", "circle"])(
  "%s retains its outline and adds unfilled diagonal marks", shape => {
    const graph = layoutGraph(parseDot(`digraph { a [shape=${shape},label="",fixedsize=true,width=1,height=.5,style="diagonals,filled,dashed",fillcolor=red,color=blue,penwidth=2] }`));
    const node = graph.nodes[0]!;
    const svg = elements(parseXml(renderSvg(graph)));
    const marks = svg.filter(e => e.name === "polyline");
    const elliptic = ["ellipse", "oval", "circle"].includes(shape);
    expect(marks).toHaveLength(elliptic ? 2 : 4);
    expect(svg.find(e => e.name === (elliptic ? "ellipse" : "rect") && e.attributes.stroke === "#0000ff")?.attributes.fill).toBe("#ff0000");
    for (const mark of marks) {
      expect(mark.attributes).toMatchObject({ fill: "none", stroke: "#0000ff", "stroke-width": "2", "stroke-dasharray": "5,3" });
      const points = mark.attributes.points!.split(" ").map(p => p.split(",").map(Number));
      expect(points).toHaveLength(2);
      const [[x1, y1], [x2, y2]] = points as [[number, number], [number, number]];
      if (elliptic) {
        expect(y1).toBe(y2);
        expect(Math.abs(y1 - node.y)).toBeCloseTo(node.height * 3 / 8, 2);
        for (const x of [x1, x2]) {
          expect(((x - node.x) / (node.width / 2)) ** 2 + ((y1 - node.y) / (node.height / 2)) ** 2).toBeCloseTo(1, 3);
        }
      } else {
        expect(Math.abs(x1 - x2)).toBeCloseTo(12, 2);
        expect(Math.abs(y1 - y2)).toBeCloseTo(12, 2);
      }
    }
  }
);

test.each([.1, .5])("diagonals override rounded corners and stay inside small boxes of height %s", height => {
  const graph = layoutGraph(parseDot(`digraph { a [shape=box,label="",fixedsize=true,width=.1,height=${height},style="rounded,diagonals"] }`));
  const svg = elements(parseXml(renderSvg(graph)));
  expect(svg.find(e => e.name === "rect" && e.attributes.stroke)?.attributes.rx).toBeUndefined();
  expect(svg.filter(e => e.name === "polyline")).toHaveLength(4);
  const node = graph.nodes[0]!;
  for (const mark of svg.filter(e => e.name === "polyline")) {
    const points = mark.attributes.points!.split(" ").map(p => p.split(",").map(Number));
    expect(Math.abs(points[0]![0]! - points[1]![0]!)).toBeCloseTo(node.width / 3, 2);
    expect(Math.abs(points[0]![1]! - points[1]![1]!)).toBeCloseTo(node.width / 3, 2);
  }
});

test.each(["box", "ellipse"])("diagonals do not implicitly fill a %s", shape => {
  const svg = elements(parseXml(renderSvg(layoutGraph(parseDot(`digraph { a [shape=${shape},label="",style=diagonals,fillcolor=red] }`)))));
  const shapes = svg.filter(e => e.attributes.stroke);
  expect(shapes).toHaveLength(shape === "box" ? 5 : 3);
  expect(shapes.every(e => e.attributes.fill === "none")).toBe(true);
});

test.each(['shape=box', 'shape=ellipse', 'shape=none,style=diagonals', 'shape=plaintext,style=diagonals', 'shape=box,style="invis,diagonals"'])(
  "omits marks for %s", attributes => {
    expect(renderSvg(layoutGraph(parseDot(`digraph { a [label="",${attributes}] }`)))).not.toContain("<polyline");
  }
);

test("diagonal marks count towards the SVG output budget", () => {
  const graph = layoutGraph(parseDot('digraph { a [style=diagonals] }'));
  const svg = renderSvg(graph);
  const bytes = new TextEncoder().encode(svg).length;
  expect(renderSvg(graph, bytes)).toBe(svg);
  expect(() => renderSvg(graph, bytes - 1)).toThrow("output byte limit exceeded");
});
