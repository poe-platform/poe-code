import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg } from "./index.js";

const layout = (source: string) =>
  layoutGraph(parseDot(source), {
    positions: [
      { x: 0, y: 0 },
      { x: 120, y: 80 },
      { x: 160, y: -80 }
    ]
  });

// Graphviz's documented ports/splines contract; coordinates belong to our
// deterministic spring layout, so assertions use the rendered node geometry.
test("spring positions preserve compass and record-field attachments", () => {
  const graph = layout(
    'graph { a [shape=record,label="<left> left|<right> right"]; a:left:n -- b:s; a:right:s -- b:n }'
  );
  const a = graph.nodes[0]!,
    b = graph.nodes[1]!;
  expect(graph.edges[0]!.points[0]).toEqual({ x: a.ports.left!.x, y: a.y - a.height / 2 });
  expect(graph.edges[1]!.points[0]).toEqual({ x: a.ports.right!.x, y: a.y + a.height / 2 });
  expect(graph.edges[0]!.points.at(-1)).toEqual({ x: b.x, y: b.y + b.height / 2 });
  expect(graph.edges[1]!.points.at(-1)).toEqual({ x: b.x, y: b.y - b.height / 2 });
});

test.each(["ellipse", "diamond", "box"])("spring endpoints lie on the %s outline", (shape) => {
  const graph = layout(`graph { node [shape=${shape}]; a -- b -- c -- a }`);
  for (const edge of graph.edges) {
    for (const [id, point] of [
      [edge.tail.id, edge.points[0]!],
      [edge.head.id, edge.points.at(-1)!]
    ] as const) {
      const node = graph.nodes.find((n) => n.id === id)!;
      const x = Math.abs(point.x - node.x) / (node.width / 2);
      const y = Math.abs(point.y - node.y) / (node.height / 2);
      expect(
        shape === "ellipse" ? x * x + y * y : shape === "diamond" ? x + y : Math.max(x, y)
      ).toBeCloseTo(1);
    }
  }
});

test.each(["line", "false", "polyline", "ortho", "true", "spline", "curved", "none", ""])(
  "spring routing respects splines=%s",
  (splines) => {
    const graph = layout(`graph { splines="${splines}"; a -- b -- c -- a; a -- a [label=loop] }`);
    for (const edge of graph.edges) {
      if (splines === "none" || splines === "") expect(edge.path).toBe("");
      else if (["true", "spline", "curved"].includes(splines)) expect(edge.path).toContain("C");
      else {
        expect(edge.path).toContain("L");
        expect(edge.path).not.toContain("C");
      }
      if (splines === "ortho")
        for (let i = 1; i < edge.points.length; i++) {
          const a = edge.points[i - 1]!,
            b = edge.points[i]!;
          expect(Math.min(Math.abs(a.x - b.x), Math.abs(a.y - b.y))).toBeCloseTo(0);
        }
      if (["line", "false"].includes(splines) && edge.tail.id !== edge.head.id)
        expect(edge.points).toHaveLength(2);
    }
    if (splines === "none" || splines === "") expect(renderSvg(graph)).not.toContain("<path ");
  }
);

test("parallel edges and self-loop labels occupy distinct space within the canvas", () => {
  const graph = layout(
    'graph { a -- b; a -- b; b -- a; a -- a [label="first loop"]; a -- a [label="second loop"] }'
  );
  expect(new Set(graph.edges.map((e) => e.path)).size).toBe(graph.edges.length);
  for (const edge of graph.edges.slice(3)) {
    const node = graph.nodes[0]!;
    expect(
      Math.abs(edge.label.x - node.x) > node.width / 2 ||
        Math.abs(edge.label.y - node.y) > node.height / 2
    ).toBe(true);
    expect(edge.label.x).toBeGreaterThan(0);
    expect(edge.label.x).toBeLessThan(graph.width);
    expect(edge.label.y).toBeGreaterThan(0);
    expect(edge.label.y).toBeLessThan(graph.height);
  }
  expect(graph.edges[3]!.label).not.toEqual(graph.edges[4]!.label);
  expect(
    layout(
      'graph { a -- b; a -- b; b -- a; a -- a [label="first loop"]; a -- a [label="second loop"] }'
    )
  ).toEqual(graph);
});

test("edge port attributes route to the same attachment as endpoint syntax", () => {
  const prefix = 'graph { a [shape=record,label="<left> left|<right> right"]; ';
  expect(layout(prefix + 'a -- b [tailport="right:s",headport=n] }').edges[0]!.points).toEqual(
    layout(prefix + "a:right:s -- b:n }").edges[0]!.points
  );
});
