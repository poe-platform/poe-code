import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

// Clipping is independent at each end, including cycle edges and self-loops.
test.each([
  ["", true, true],
  ["headclip=true,tailclip=true", true, true],
  ["headclip=false", true, false],
  ["tailclip=false", false, true],
  ["headclip=false,tailclip=false", false, false]
])("routes endpoints with %s", (attributes, tailclip, headclip) => {
  const graph = layoutGraph(parseDot(`digraph { edge [${attributes}]; a -> b -> c -> a; b -> b }`));
  expect(graph.edges.some((edge) => edge.reversed)).toBe(true);
  for (const edge of graph.edges) {
    for (const [ref, point, clip] of [
      [edge.tail, edge.points[0]!, tailclip],
      [edge.head, edge.points.at(-1)!, headclip]
    ] as const) {
      const node = graph.nodes.find((candidate) => candidate.id === ref.id)!;
      const radius =
        ((point.x - node.x) / (node.width / 2)) ** 2 +
        ((point.y - node.y) / (node.height / 2)) ** 2;
      expect(radius).toBeCloseTo(clip ? 1 : 0);
    }
    expect(edge.points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y))).toBe(
      true
    );
  }
});

test.each(["true", "line", "polyline", "ortho"])(
  "keeps unclipped positioned endpoints with %s routing",
  (splines) => {
    const graph = layoutGraph(
      parseDot(`digraph { splines=${splines}; a -> b [headclip=false,tailclip=false] }`),
      {
        positions: [
          { x: 0, y: 0 },
          { x: 160, y: 80 }
        ]
      }
    );
    expect(graph.nodes[0]).toMatchObject(graph.edges[0]!.points[0]!);
    expect(graph.nodes[1]).toMatchObject(graph.edges[0]!.points.at(-1)!);
  }
);

test.each(["", ":e", ":c", ":_"])("preserves record ports with compass '%s'", (compass) => {
  const graph = layoutGraph(
    parseDot(`digraph {
    node [shape=record,label="<left> Left|<right> Right"];
    a:right${compass} -> b:left${compass} [headclip=false,tailclip=false]
  }`)
  );
  for (const [i, port] of ["right", "left"].entries()) {
    const center = graph.nodes[i]!.ports[port]!;
    const point = i === 0 ? graph.edges[0]!.points[0]! : graph.edges[0]!.points.at(-1)!;
    expect(point.x).toBeCloseTo(center.x + (compass === ":e" ? center.width / 2 : 0));
    expect(point.y).toBeCloseTo(center.y);
  }
});

test("preserves explicit compass ports when clipping is disabled", () => {
  const graph = layoutGraph(parseDot("digraph { a:e -> b:w [headclip=false,tailclip=false] }"));
  const [a, b] = graph.nodes;
  expect(graph.edges[0]!.points[0]).toEqual({ x: a!.x + a!.width / 2, y: a!.y });
  expect(graph.edges[0]!.points.at(-1)).toEqual({ x: b!.x - b!.width / 2, y: b!.y });
});

test.each(["forward", "back", "both", "none"])(
  "preserves dir=%s with unclipped endpoints",
  (dir) => {
    const graph = layoutGraph(
      parseDot(`digraph { a -> b [headclip=false,tailclip=false,dir=${dir}] }`)
    );
    const svg = renderSvg(graph);
    expect(svg.includes('class="arrowhead"')).toBe(dir === "forward" || dir === "both");
    expect(svg.includes('class="arrowtail"')).toBe(dir === "back" || dir === "both");
    expect(graph.edges[0]!.points[0]!.y).toBeLessThan(graph.edges[0]!.points.at(-1)!.y);
    expect(svg).not.toBe(renderSvg(layoutGraph(parseDot(`digraph { a -> b [dir=${dir}] }`))));
  }
);

test("keeps disabled clipping after scaling the layout", () => {
  const graph = layoutGraph(
    parseDot('digraph { ratio=expand; size="8,8"; a -> b [headclip=false,tailclip=false] }')
  );
  expect(graph.nodes[0]).toMatchObject(graph.edges[0]!.points[0]!);
  expect(graph.nodes[1]).toMatchObject(graph.edges[0]!.points.at(-1)!);
});
