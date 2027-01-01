import { expect, test } from "vitest";
import { layoutGraph, parseDot } from "./index.js";
import { resolveGraph } from "./model.js";

// Graphviz 12.2.1 grammar.y newedge/mkport: explicit ports replace the
// existing endpoint, while an omitted port leaves it unchanged.
test.each([
  ["digraph", "a:p -> b:q; a:r -> b:t"],
  ["graph", "a:p -- b:q; b:t -- a:r"]
])("updates strict %s record ports and routes without adding an edge", (kind, edges) => {
  const graph = parseDot(`strict ${kind} {
    a [shape=record,label="<p> old|<r> new"];
    b [shape=record,label="<q> old|<t> new"];
    ${edges}
  }`);
  expect(resolveGraph(graph).edges).toEqual([
    { tail: { id: "a", port: "r" }, head: { id: "b", port: "t" }, attributes: {} }
  ]);
  const layout = layoutGraph(graph);
  expect(layout.edges).toHaveLength(1);
  const [a, b] = layout.nodes;
  expect(layout.edges[0]!.points[0]).toEqual({
    x: a!.ports.r!.x, y: expect.closeTo(a!.ports.r!.y + a!.ports.r!.height / 2)
  });
  expect(layout.edges[0]!.points.at(-1)).toEqual({
    x: b!.ports.t!.x, y: expect.closeTo(b!.ports.t!.y - b!.ports.t!.height / 2)
  });
});

test("retains omitted ports and merges explicit attributes without reapplying defaults", () => {
  const graph = parseDot(`strict digraph {
    edge [color=red]; a:p:n -> b:q:s [weight=2];
    edge [color=blue]; a:r -> b [label=updated]; a -> b [weight=3];
  }`);
  expect(resolveGraph(graph).edges).toEqual([{
    tail: { id: "a", port: "r" },
    head: { id: "b", port: "q", compass: "s" },
    attributes: { color: "red", weight: "3", label: "updated" }
  }]);
});

test("maps a single explicit compass to the reversed undirected endpoint", () => {
  const graph = parseDot("strict graph { b:q:s -- a:p:n; a:e -- b [color=blue] }");
  expect(resolveGraph(graph).edges).toEqual([{
    tail: { id: "b", port: "q", compass: "s" },
    head: { id: "a", compass: "e" },
    attributes: { color: "blue" }
  }]);
});

test("updates both strict self-loop endpoints independently", () => {
  const graph = parseDot("strict graph { a:p:n -- a:q:s; a:r -- a:t }");
  expect(resolveGraph(graph).edges).toEqual([{
    tail: { id: "a", port: "r" }, head: { id: "a", port: "t" }, attributes: {}
  }]);
});
