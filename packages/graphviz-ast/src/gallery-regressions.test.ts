import { expect, test } from "vitest";
import { labelSize, layoutGraph, parseDot, renderSvg } from "./index.js";

test.each(["triangle", "invtriangle"])("fits centered label corners inside %s", (shape) => {
  const node = layoutGraph(parseDot(`digraph { a [shape=${shape},label="triangle label\\nsecond line"] }`)).nodes[0]!;
  const label = labelSize(node.attributes);
  const available = node.width * (0.5 - label.height / (2 * node.height));
  expect(available).toBeGreaterThan(label.width);
});

test.each(['', ',width=2,height=1,fixedsize=true'])("keeps square dimensions equal %s", (attributes) => {
  const node = layoutGraph(parseDot(`digraph { a [shape=square,label=square${attributes}] }`)).nodes[0]!;
  expect(node.width).toBe(node.height);
});

test("renders rounded cluster corners", () => {
  const svg = renderSvg(layoutGraph(parseDot('digraph { subgraph cluster_a {style=rounded; a;} }')));
  expect(svg).toMatch(/class="cluster"[^]*?<rect[^>]* rx="8"/);
});

test.each(["LR", "TB"])("separates default self-loop labels in %s", (rankdir) => {
  const edge = layoutGraph(parseDot(`digraph {rankdir=${rankdir}; splines=ortho; a->a[label=loop,headlabel=head,taillabel=tail]}`)).edges[0]!;
  for (const [i, label] of edge.endpointLabels!.entries()) {
    const origin = i === 0 ? edge.points[0]! : edge.points.at(-1)!;
    const axis = rankdir === "LR" ? "x" : "y";
    const dimension = rankdir === "LR" ? "width" : "height";
    expect(Math.abs(label[axis] - origin[axis])).toBeGreaterThan(label[dimension] / 2);
  }
  const labels = [...edge.endpointLabels!, {...edge.label, ...labelSize(edge.attributes)}];
  for (let i = 0; i < labels.length; i++) for (let j = i + 1; j < labels.length; j++) {
    const a = labels[i]!, b = labels[j]!;
    expect(Math.abs(a.x-b.x) >= (a.width+b.width)/2 || Math.abs(a.y-b.y) >= (a.height+b.height)/2).toBe(true);
  }
});
