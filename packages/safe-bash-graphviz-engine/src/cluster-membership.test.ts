import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

// Recorded Graphviz membership arrays; geometry is intentionally not compared.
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
  },
  {
    name: "ordinary parent of a cluster",
    source: "digraph { subgraph outer { subgraph cluster_s { a; b; } } a -> b; }",
    scopes: [
      { name: "outer", _gvid: 0, nodes: [2, 3], edges: [0] },
      { name: "cluster_s", _gvid: 1, nodes: [2, 3], edges: [0] }
    ],
    edges: [{ _gvid: 0, tail: 2, head: 3 }]
  },
  {
    name: "ordinary child of a cluster",
    source: "digraph { subgraph cluster_s { subgraph ordinary { a; b; } } a -> b; }",
    scopes: [
      { name: "cluster_s", _gvid: 0, nodes: [2, 3], edges: [0] },
      { name: "ordinary", _gvid: 1, nodes: [2, 3], edges: undefined }
    ],
    edges: [{ _gvid: 0, tail: 2, head: 3 }]
  },
  {
    name: "parallel edges and self loop",
    source: "digraph { a -> b; subgraph cluster_s { a -> b; b -> b; } b -> c; }",
    scopes: [{ name: "cluster_s", _gvid: 0, nodes: [1, 2], edges: [0, 1, 2] }],
    edges: [
      { _gvid: 0, tail: 1, head: 2 },
      { _gvid: 1, tail: 1, head: 2 },
      { _gvid: 2, tail: 2, head: 2 },
      { _gvid: 3, tail: 2, head: 3 }
    ]
  },
  {
    name: "strict undirected edges and self loop",
    source: "strict graph { a -- b; subgraph cluster_s { a; b; b -- a; b -- b; } b -- c; }",
    scopes: [{ name: "cluster_s", _gvid: 0, nodes: [1, 2], edges: [0, 1] }],
    edges: [
      { _gvid: 0, tail: 1, head: 2 },
      { _gvid: 1, tail: 2, head: 2 },
      { _gvid: 2, tail: 2, head: 3 }
    ]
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
