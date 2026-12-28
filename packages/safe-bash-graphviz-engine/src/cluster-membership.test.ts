import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

// Membership arrays recorded with Graphviz 2.43.0 and 16.1.3.
const cases = [
  {
    name: "root edge after cluster",
    source: "digraph { subgraph cluster_s { a; b; } a -> b; }",
    scopes: [{ name: "cluster_s", _gvid: 0, nodes: [1, 2], edges: [0] }],
    edges: [{ _gvid: 0, tail: 1, head: 2 }]
  },
  {
    name: "root edge before cluster",
    source: "digraph { a -> b; subgraph cluster_s { a; b; } }",
    scopes: [{ name: "cluster_s", _gvid: 0, nodes: [1, 2], edges: [0] }],
    edges: [{ _gvid: 0, tail: 1, head: 2 }]
  },
  {
    name: "nested clusters",
    source: "digraph { subgraph cluster_outer { subgraph cluster_s { a; b; } } a -> b; }",
    scopes: [
      { name: "cluster_outer", _gvid: 0, nodes: [2, 3], edges: [0] },
      { name: "cluster_s", _gvid: 1, nodes: [2, 3], edges: [0] }
    ],
    edges: [{ _gvid: 0, tail: 2, head: 3 }]
  },
  {
    name: "ordinary subgraph",
    source: "digraph { subgraph s { a; b; } a -> b; }",
    scopes: [{ name: "s", _gvid: 0, nodes: [1, 2], edges: undefined }],
    edges: [{ _gvid: 0, tail: 1, head: 2 }]
  },
  {
    name: "overlapping ordinary subgraphs",
    source: "digraph { subgraph s { a; b; } subgraph t { a; b; } a -> b; }",
    scopes: [
      { name: "s", _gvid: 0, nodes: [2, 3], edges: undefined },
      { name: "t", _gvid: 1, nodes: [2, 3], edges: undefined }
    ],
    edges: [{ _gvid: 0, tail: 2, head: 3 }]
  },
  {
    name: "edge declared inside cluster",
    source: "digraph { subgraph cluster_s { a -> b; } }",
    scopes: [{ name: "cluster_s", _gvid: 0, nodes: [1, 2], edges: [0] }],
    edges: [{ _gvid: 0, tail: 1, head: 2 }]
  },
  {
    name: "edge crossing cluster boundary",
    source: "digraph { subgraph cluster_s { a; b; } a -> c; }",
    scopes: [{ name: "cluster_s", _gvid: 0, nodes: [1, 2], edges: undefined }],
    edges: [{ _gvid: 0, tail: 1, head: 3 }]
  }
];

for (const format of ["dot_json", "xdot_json", "json0", "json"]) {
  test.each(cases)(`${format} preserves $name membership`, async ({ source, scopes, edges }) => {
    const result = JSON.parse(new TextDecoder().decode(
      await renderGraph(source, format, "dot", {}, settings({}))
    ));
    expect(result._subgraph_cnt).toBe(scopes.length);
    expect(result.objects.slice(0, result._subgraph_cnt).map(
      ({ name, _gvid, nodes, edges }: typeof scopes[number]) => ({ name, _gvid, nodes, edges })
    )).toEqual(scopes);
    expect(result.edges.map(
      ({ _gvid, tail, head }: typeof edges[number]) => ({ _gvid, tail, head })
    )).toEqual(edges);
  });
}
