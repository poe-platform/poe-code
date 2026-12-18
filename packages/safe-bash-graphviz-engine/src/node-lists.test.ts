import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test.each([
  "digraph { a,b -> c,d }",
  "digraph { a,a -> b,b }",
  "strict digraph { a,a -> b,b }"
])("admits every comma-list product before expansion: %s", async (source) => {
  await expect(renderGraph(source, "canon", "dot", {}, settings({ limits: { maxEdges: 3 } })))
    .rejects.toThrow("edge limit exceeded");
  await expect(renderGraph(source, "canon", "dot", {}, settings({ limits: { maxEdges: 4 } })))
    .resolves.toBeInstanceOf(Uint8Array);
  // One statement and four candidate edges: (1 + 4 * 1)^2 = 25, even for strict graphs.
  await expect(renderGraph(source, "canon", "dot", {}, settings({ limits: { maxLayoutCost: 24 } })))
    .rejects.toThrow("layout cost limit exceeded");
  await expect(renderGraph(source, "canon", "dot", {}, settings({ limits: { maxLayoutCost: 25 } })))
    .resolves.toBeInstanceOf(Uint8Array);
});

test("node admission includes every list member", async () => {
  await expect(renderGraph("digraph { a,b -> c,d }", "canon", "dot", {}, settings({ limits: { maxNodes: 3 } })))
    .rejects.toThrow("node limit exceeded");
  await expect(renderGraph("digraph { a,a -> b,b }", "canon", "dot", {}, settings({ limits: { maxNodes: 2 } })))
    .resolves.toBeInstanceOf(Uint8Array);
});

test.each(["json", "dot_json"])("%s retains all list edges and their cluster ownership", async (format) => {
  const result = JSON.parse(new TextDecoder().decode(await renderGraph(
    'digraph { subgraph cluster_x { a,b -> c,d [color=red] } }', format, "dot", {}, settings({})
  )));
  expect(result._subgraph_cnt).toBe(1);
  expect(result.objects[0]).toMatchObject({ nodes: [1, 2, 3, 4], edges: [0, 1, 2, 3] });
  expect(result.edges.map(({ tail, head, color }: { tail: number; head: number; color: string }) => [tail, head, color]))
    .toEqual([[1, 3, "red"], [1, 4, "red"], [2, 3, "red"], [2, 4, "red"]]);
});
