import { expect, test } from "vitest";
import { parseDot } from "./dot.js";
import { resolveGraph } from "./model.js";

test("reopens a cluster with retained defaults, attributes and unique membership", () => {
  const model = resolveGraph(
    parseDot(`digraph {
    subgraph cluster_x { label=first; node[color=red]; edge[color=blue]; a }
    node[color=green]; edge[color=green];
    subgraph cluster_x { label=second; a -> b; node[shape=box] }
    subgraph cluster_x { c }
    d
  }`)
  );
  expect(model.clusters).toEqual([
    { id: "cluster_x", attributes: { bgcolor: "#ffffff", label: "second" }, nodes: ["a", "b", "c"] }
  ]);
  expect(model.nodes.map(({ id, attributes }) => [id, attributes])).toEqual([
    ["a", { color: "red" }],
    ["b", { color: "red" }],
    ["c", { color: "red", shape: "box" }],
    ["d", { color: "green" }]
  ]);
  expect(model.edges[0]?.attributes).toEqual({ color: "blue" });
});

test("expands reopened endpoints using membership at each edge statement", () => {
  const model = resolveGraph(
    parseDot(`digraph {
    subgraph s { a }
    subgraph s { b } -> c
    subgraph s { d } -> e
  }`)
  );
  expect(model.edges.map(({ tail, head }) => [tail.id, head.id])).toEqual([
    ["a", "c"],
    ["b", "c"],
    ["a", "e"],
    ["b", "e"],
    ["d", "e"]
  ]);
});

test("retains nested scope identity and rank membership across reopenings", () => {
  const model = resolveGraph(
    parseDot(`digraph {
    subgraph cluster_outer { subgraph cluster_inner { rank=same; a } }
    subgraph cluster_outer { subgraph cluster_inner { b } }
  }`)
  );
  expect(model.clusters.map(({ id, nodes, parent }) => ({ id, nodes, parent }))).toEqual([
    { id: "cluster_inner", nodes: ["a", "b"], parent: "cluster_outer" },
    { id: "cluster_outer", nodes: ["a", "b"], parent: undefined }
  ]);
  expect(model.ranks).toEqual([{ rank: "same", nodes: ["a", "b"] }]);
});

test("anonymous scopes keep their own defaults and membership", () => {
  const model = resolveGraph(
    parseDot(`digraph {
    { node[color=red]; a } -> x
    { b } -> y
  }`)
  );
  expect(model.nodes.find(({ id }) => id === "b")?.attributes).toEqual({});
  expect(model.edges.map(({ tail, head }) => [tail.id, head.id])).toEqual([
    ["a", "x"],
    ["b", "y"]
  ]);
});

test("all endpoints see a named scope's membership after the complete chain is parsed", () => {
  const model = resolveGraph(parseDot("digraph { subgraph s { a } -> subgraph s { b } }"));
  expect(model.edges.map(({ tail, head }) => [tail.id, head.id])).toEqual([
    ["a", "a"],
    ["a", "b"],
    ["b", "a"],
    ["b", "b"]
  ]);
});
