import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";
import fixtures from "./fixtures/patchwork-16.1.3.json";
import { labelSize } from "./metrics.js";

test("patchwork SVG reserves output padding without changing tile areas", () => {
  const graph = layoutGraph(parseDot('graph { pad="0.15,0.2"; a; b }'), { graph: { layout: "patchwork" } });
  const svg = renderSvg(graph);
  const bounds = svg.match(/viewBox="([^"]+)"/)![1]!.split(" ").map(Number);
  expect(bounds[0]).toBe(-10.8);
  expect(bounds[1]).toBe(-14.4);
  expect(bounds[2]).toBeCloseTo(graph.width + 21.6, 2);
  expect(bounds[3]).toBeCloseTo(graph.height + 28.8, 2);
  expect(graph.nodes[0]!.width * graph.nodes[0]!.height).toBeCloseTo(1000, 4);
});

test.each([
  '"a long label that crosses neighbouring tiles"',
  '<<TABLE BORDER="1"><TR><TD>Wide HTML label</TD></TR><TR><TD>second row</TD></TR></TABLE>>',
  '"first\\nsecond\\nthird\\nfourth"'
])("patchwork fits complete labels inside their area tiles: %s", label => {
  const graph = layoutGraph(parseDot(`graph { a[label=${label}]; b }`), { graph: { layout: "patchwork" } });
  const node = graph.nodes[0]!;
  const svg = renderSvg(graph);
  const scale = Number(svg.match(/<g transform="translate\([^)]*\) scale\(([^)]+)\)">/)?.[1] ?? 1);
  const size = labelSize(node.attributes);
  expect(size.width * scale).toBeLessThanOrEqual(node.width - 4);
  expect(size.height * scale).toBeLessThanOrEqual(node.height - 4);
  expect(node.width * node.height).toBeCloseTo(1000, 4);
  expect(svg).toContain(label.startsWith("<<") ? "Wide HTML label" : label.includes("first") ? "fourth" : "a long label that crosses neighbouring tiles");
});

// Recorded upstream geometry, with tolerance for Graphviz's serialized precision.
test.each(fixtures.cases)("patchwork matches Graphviz 16.1.3: $name", ({ name, source, bb, objects, edges }) => {
  const graph = layoutGraph(parseDot(source), { graph: { layout: "patchwork" } });
  const bounds = bb.split(",").map(Number);
  expect(graph.width).toBeCloseTo(bounds[2]!, 2);
  expect(graph.height).toBeCloseTo(bounds[3]!, 2);
  expect(graph.nodes.map(node => node.id)).toEqual(objects.filter(node => "pos" in node).map(node => node.name));
  for (const expected of objects) {
    if ("pos" in expected) {
      const node = graph.nodes.find(node => node.id === expected.name)!;
      const [x, y] = expected.pos!.split(",").map(Number);
      // Upstream's C qsort can permute tied areas. Our sort preserves input order.
      if (name === "area-defaults" && ["b", "c", "d"].includes(node.id)) {
        const matching = objects.find(candidate => "pos" in candidate &&
          Math.abs(Number(candidate.width) - node.width / 72) < 0.00005 &&
          Math.abs(Number(candidate.pos!.split(",")[0]) - node.x) < 0.005);
        expect(matching).toBeDefined();
      } else expect(node.x).toBeCloseTo(x!, 2);
      expect(graph.height - node.y).toBeCloseTo(y!, 2);
      expect(node.width / 72).toBeCloseTo(Number(expected.width), 4);
      expect(node.height / 72).toBeCloseTo(Number(expected.height), 4);
      expect(node.attributes.shape).toBe(expected.shape);
    } else if ("bb" in expected) {
      const cluster = graph.clusters.find(cluster => cluster.id === expected.name)!;
      const [left, bottom, right, top] = expected.bb!.split(",").map(Number);
      expect(cluster.x).toBeCloseTo(left!, 2);
      expect(graph.height - cluster.y - cluster.height).toBeCloseTo(bottom!, 2);
      expect(cluster.x + cluster.width).toBeCloseTo(right!, 2);
      expect(graph.height - cluster.y).toBeCloseTo(top!, 2);
    }
  }
  expect(graph.edges.map(edge => [edge.tail.id, edge.head.id])).toEqual(
    edges.map(edge => [objects[edge.tail]!.name, objects[edge.head]!.name])
  );
  for (const edge of graph.edges) {
    expect(edge.points).toEqual([]);
    expect(edge.path).toBe("");
  }
  expect(renderSvg(graph)).not.toContain('class="edge"');
});

test("patchwork checks work and caller cancellation during tree construction", () => {
  const ast = parseDot("graph { a; b; c }");
  expect(() => layoutGraph(ast, { graph: { layout: "patchwork" }, maxLayoutCost: 1 }))
    .toThrow("graph layout cost limit exceeded");
  const reason = new Error("owner stopped");
  let checks = 0;
  expect(() => layoutGraph(ast, {
    graph: { layout: "patchwork" },
    checkBudget() { if (++checks === 12) throw reason; }
  })).toThrow(reason);
});

test.each(['area="1e309"', 'area="1e308"', 'area="1e-320"'])("patchwork rejects unrepresentable rectangles: %s", attribute => {
  expect(() => layoutGraph(parseDot(`graph { a[${attribute}]; b }`), { graph: { layout: "patchwork" } }))
    .toThrow("patchwork geometry");
});
