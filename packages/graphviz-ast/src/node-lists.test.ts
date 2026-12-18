import { expect, test } from "vitest";
import { parseDot, serializeDot } from "./dot.js";
import { resolveGraph } from "./model.js";

test.each([
  ["digraph { a,b -> c }", [["a", "c"], ["b", "c"]]],
  ["digraph { a -> b,c }", [["a", "b"], ["a", "c"]]],
  ["digraph { a,b -> c,d }", [["a", "c"], ["a", "d"], ["b", "c"], ["b", "d"]]],
  ["graph { a,b -- c,d -- e }", [["a", "c"], ["a", "d"], ["b", "c"], ["b", "d"], ["c", "e"], ["d", "e"]]],
  ["digraph { a; b -> c; d }", [["b", "c"]]],
  ["digraph { a,a -> b,b }", [["a", "b"], ["a", "b"], ["a", "b"], ["a", "b"]]],
  ["strict digraph { a,a -> b,b }", [["a", "b"]]]
] satisfies [string, string[][]][])("preserves node-list products and statement boundaries: %s", (source, expected) => {
  const ast = parseDot(source);
  for (const graph of [ast, parseDot(serializeDot(ast))]) {
    expect(resolveGraph(graph).edges.map(({ tail, head }) => [tail.id, head.id])).toEqual(expected);
  }
});

test("shares explicit attributes across listed nodes and edges without losing ports", () => {
  const ast = parseDot(`digraph {
    node [shape=box]; a,b [color=red];
    a:p:n,b:q:s -> c:r:e,d:t:w [color=blue,label=shared]
  }`);
  for (const graph of [ast, parseDot(serializeDot(ast))]) {
    const model = resolveGraph(graph);
    expect(model.nodes.map(({ attributes }) => attributes)).toEqual([
      { shape: "box", color: "red" }, { shape: "box", color: "red" },
      { shape: "box" }, { shape: "box" }
    ]);
    expect(model.edges.map(({ tail, head }) => [tail, head])).toEqual([
      [{ id: "a", port: "p", compass: "n" }, { id: "c", port: "r", compass: "e" }],
      [{ id: "a", port: "p", compass: "n" }, { id: "d", port: "t", compass: "w" }],
      [{ id: "b", port: "q", compass: "s" }, { id: "c", port: "r", compass: "e" }],
      [{ id: "b", port: "q", compass: "s" }, { id: "d", port: "t", compass: "w" }]
    ]);
    expect(model.edges.map(({ attributes }) => attributes)).toEqual(
      Array(4).fill({ color: "blue", label: "shared" })
    );
  }
});

test("combines node lists with subgraph endpoints without inventing scopes", () => {
  const model = resolveGraph(parseDot("digraph { subgraph cluster_x { a,b -> { c; d } } }"));
  expect(model.clusters).toHaveLength(1);
  expect(model.clusters[0]?.nodes).toEqual(["a", "b", "c", "d"]);
  expect(model.edges).toHaveLength(4);
});
