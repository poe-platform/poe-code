import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

// Graphviz attribute contract: compound edges end at the named cluster frame;
// size is an inch bound, ratio is height/width, dpi scales rendered output only.
test.each(["TB", "BT", "LR", "RL"])("compound clips both ends in %s", (rankdir) => {
  const source = `digraph { rankdir=${rankdir}; compound=true;
    subgraph cluster_a { a } subgraph cluster_b { b }
    a -> b [ltail=cluster_a, lhead=cluster_b]; }`;
  const graph = layoutGraph(parseDot(source));
  for (const [id, point] of [
    ["cluster_a", graph.edges[0]!.points[0]!],
    ["cluster_b", graph.edges[0]!.points.at(-1)!]
  ] as const) {
    const c = graph.clusters.find((c) => c.id === id)!;
    expect(
      Math.min(
        Math.abs(point.x - c.x),
        Math.abs(point.x - c.x - c.width),
        Math.abs(point.y - c.y),
        Math.abs(point.y - c.y - c.height)
      )
    ).toBeLessThan(0.001);
  }
  const normal = layoutGraph(parseDot(source.replace("compound=true", "compound=false")));
  expect(graph.edges[0]!.points).not.toEqual(normal.edges[0]!.points);
});

test("size bounds output without changing node geometry; bang permits enlargement", () => {
  const normal = layoutGraph(parseDot("digraph { a -> b }"));
  const small = layoutGraph(parseDot('digraph { size="0.5,0.5"; a -> b }'));
  expect(small.nodes).toEqual(normal.nodes);
  const svg = renderSvg(small);
  const dimensions = svg.slice(0, svg.indexOf("viewBox"));
  expect(dimensions).toContain('height="36pt"');
  expect(renderSvg(layoutGraph(parseDot('digraph { size="10,10"; a -> b }')))).toContain(
    `height="${Math.round(normal.height * 1000) / 1000}pt"`
  );
  expect(renderSvg(layoutGraph(parseDot('digraph { size="10,10!"; a -> b }')))).toContain(
    'height="720pt"'
  );
});

test("numeric ratio and fill expand layout while preserving node dimensions", () => {
  for (const attributes of ["ratio=2", 'ratio=fill; size="2,4"']) {
    const graph = layoutGraph(parseDot(`digraph { ${attributes}; a -> b }`));
    expect(graph.height / graph.width).toBeCloseTo(2);
    const normal = layoutGraph(parseDot("digraph { a -> b }"));
    expect(graph.nodes[0]!.width).toBe(normal.nodes[0]!.width);
    expect(graph.nodes[0]!.height).toBe(normal.nodes[0]!.height);
  }
});

test("dpi scales SVG dimensions but leaves the viewBox and layout unchanged", () => {
  const graph = layoutGraph(parseDot("digraph { a -> b }"));
  const svg = renderSvg(graph);
  const high = renderSvg({ ...graph, attributes: { ...graph.attributes, dpi: "192" } });
  expect(high).toContain(`width="${Math.round(graph.width * 2 * 1000) / 1000}pt"`);
  expect(high.slice(high.indexOf("viewBox"))).toBe(svg.slice(svg.indexOf("viewBox")));
});

test("missing or unrelated logical clusters leave the ordinary edge unchanged", () => {
  const graph = (attrs: string) =>
    layoutGraph(
      parseDot(`digraph { compound=true;
    subgraph cluster_a { a } subgraph cluster_other { c } a -> b ${attrs}; }`)
    );
  expect(graph("[ltail=missing, lhead=cluster_other]").edges[0]!.points).toEqual(
    graph("").edges[0]!.points
  );
});

test.each(["spline", "polyline", "ortho", "line"])(
  "nested compound %s routes stop at the outer frame",
  (splines) => {
    const graph = layoutGraph(
      parseDot(`digraph { compound=true; splines=${splines};
    subgraph cluster_outer { subgraph cluster_inner { a } }
    a -> b [ltail=cluster_outer, label="exit", minlen=3]; }`)
    );
    const cluster = graph.clusters.find((c) => c.id === "cluster_outer")!;
    const edge = graph.edges[0]!;
    expect(edge.points[0]!.y).toBeCloseTo(cluster.y + cluster.height);
    expect(edge.points.every((p) => p.y >= cluster.y + cluster.height)).toBe(true);
    expect(edge.path).not.toBe("");
  }
);

test("ratio fill uses the requested canvas even when it is larger", () => {
  const graph = layoutGraph(parseDot('digraph { ratio=fill; size="2,4"; a -> b }'));
  expect(renderSvg(graph)).toContain('width="144pt" height="288pt"');
});
