import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";
import { parseXml, type Element } from "./xml.js";

function elements(element: Element): Element[] {
  return [element, ...element.children.flatMap(child => typeof child === "string" ? [] : elements(child))];
}

// Recorded with Graphviz 16.1.3 (@viz-js/viz 3.32.0); no reference runtime in tests.
test.each([
  ["red:blue", [0.5, 0.5]],
  ["red;.25:blue", [0.25, 0.75]],
  ["red:blue;.2:green", [0.4, 0.2, 0.4]],
  ["red;.2:blue;.3", [0.2, 0.8]],
  ["red;0:blue", [0.5, 0.5]],
  ["red;.8:blue;.8:green", [0.8, 0.2]],
  ["red;1.2:blue", [1]],
  ["red", [1]],
  ["red;-1:blue", []],
  ["red;nan:blue", []]
] as const)("renders striped fill %s with weighted widths and a separate outline", (fill, weights) => {
  const layout = layoutGraph(parseDot(`digraph { a [shape=box,label="",fixedsize=true,width=1,height=.5,style="striped,filled,rounded,dashed",color=purple,penwidth=4,fillcolor="${fill}"] }`));
  const svg = renderSvg(layout);
  const group = elements(parseXml(svg)).find(e => e.attributes.class === "node")!;
  const shapes = elements(group).filter(e => ["rect", "polygon", "path"].includes(e.name));
  const outline = shapes.pop()!;
  const node = layout.nodes[0]!;
  expect(shapes).toHaveLength(weights.length);
  let left = node.x - node.width / 2;
  for (const [i, stripe] of shapes.entries()) {
    expect(stripe.attributes.fill).toBe(["#ff0000", "#0000ff", "#00ff00"][i]);
    expect(Number(stripe.attributes.x)).toBeCloseTo(left, 2);
    expect(Number(stripe.attributes.width)).toBeCloseTo(node.width * weights[i]!, 2);
    expect(Number(stripe.attributes.height)).toBe(node.height);
    expect(stripe.attributes.stroke).toBe("#a020f0");
    expect(stripe.attributes["stroke-width"]).toBe("0.5");
    left += node.width * weights[i]!;
  }
  expect(outline.attributes.fill).toBe("none");
  expect(outline.attributes.stroke).toBe("#a020f0");
  expect(outline.attributes["stroke-width"]).toBe("4");
  expect(outline.attributes["stroke-dasharray"]).toBe("5,3");
  expect(outline.attributes.rx).toBeUndefined();
  expect(() => renderSvg(layout, new TextEncoder().encode(svg).length - 1)).toThrow("output byte limit");
});

test.each(["box", "rect", "rectangle", "square", "ellipse", "record", "Mrecord"])(
  "restricts stripes to rectangular polygon nodes: %s", shape => {
    const svg = renderSvg(layoutGraph(parseDot(`digraph {a[shape=${shape},label="",style=striped,fillcolor="red:blue"]}`)));
    const fills = elements(parseXml(svg)).filter(e => e.attributes.fill === "#ff0000" || e.attributes.fill === "#0000ff");
    expect(fills).toHaveLength(["box", "rect", "rectangle", "square"].includes(shape) ? 2 : 0);
  }
);
