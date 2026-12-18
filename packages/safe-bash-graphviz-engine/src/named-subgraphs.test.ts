import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const source = "digraph { subgraph s { a } subgraph s { b } -> c }";

test.each(["canon", "svg"])(
  "%s admission counts reopened edge products before layout",
  async (format) => {
    await expect(
      renderGraph(source, format, "dot", {}, settings({ limits: { maxEdges: 1 } }))
    ).rejects.toThrow("edge limit exceeded");
    await expect(
      renderGraph(source, format, "dot", {}, settings({ limits: { maxEdges: 2 } }))
    ).resolves.toBeInstanceOf(Uint8Array);
  }
);

test("layout cost includes the retained endpoint membership", async () => {
  // Four statements and two edges: (4 + 2 * 4)^2 = 144.
  await expect(
    renderGraph(source, "canon", "dot", {}, settings({ limits: { maxLayoutCost: 143 } }))
  ).rejects.toThrow("layout cost limit exceeded");
  await expect(
    renderGraph(source, "canon", "dot", {}, settings({ limits: { maxLayoutCost: 144 } }))
  ).resolves.toBeInstanceOf(Uint8Array);
});

test.each(["json", "dot_json"])(
  "%s emits one reopened subgraph and its combined edges",
  async (format) => {
    const result = JSON.parse(
      new TextDecoder().decode(
        await renderGraph(
          `digraph {
    subgraph cluster_x { label=first; node[color=red]; a }
    subgraph cluster_x { label=second; a -> b }
    subgraph cluster_x {} -> c
  }`,
          format,
          "dot",
          {},
          settings({})
        )
      )
    );
    expect(result._subgraph_cnt).toBe(1);
    expect(result.objects[0]).toMatchObject({
      name: "cluster_x",
      label: "second",
      nodes: [1, 2],
      edges: [0]
    });
    expect(result.objects[2]).toMatchObject({ name: "b", color: "red" });
    expect(
      result.edges.map((edge: { tail: number; head: number }) => [edge.tail, edge.head])
    ).toEqual([
      [1, 2],
      [1, 3],
      [2, 3]
    ]);
  }
);

test("admission counts scopes reopened within one chain and nested reopenings", async () => {
  for (const input of [
    "digraph { subgraph s { a } -> subgraph s { b } }",
    "digraph { subgraph outer { subgraph inner { a } } subgraph outer { subgraph inner { b } } -> { c; d } }"
  ]) {
    await expect(
      renderGraph(input, "canon", "dot", {}, settings({ limits: { maxEdges: 3 } }))
    ).rejects.toThrow("edge limit exceeded");
    await expect(
      renderGraph(input, "canon", "dot", {}, settings({ limits: { maxEdges: 4 } }))
    ).resolves.toBeInstanceOf(Uint8Array);
  }
});

test("reopening deduplicates nodes without merging anonymous endpoint scopes", async () => {
  await expect(
    renderGraph(
      "digraph { subgraph s { a } subgraph s { a; b } }",
      "canon",
      "dot",
      {},
      settings({ limits: { maxNodes: 1 } })
    )
  ).rejects.toThrow("node limit exceeded");
  await expect(
    renderGraph(
      "digraph { subgraph s { a } subgraph s { a } }",
      "canon",
      "dot",
      {},
      settings({ limits: { maxNodes: 1 } })
    )
  ).resolves.toBeInstanceOf(Uint8Array);
  await expect(
    renderGraph(
      "digraph { { a } -> c; { b } -> d }",
      "canon",
      "dot",
      {},
      settings({ limits: { maxEdges: 2 } })
    )
  ).resolves.toBeInstanceOf(Uint8Array);
});
