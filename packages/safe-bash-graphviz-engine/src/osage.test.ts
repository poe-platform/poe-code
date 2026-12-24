import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";
import reference from "./fixtures/osage.json" with { type: "json" };

test.each(reference.cases)("osage matches upstream packing: $name", async (entry) => {
  const bytes = await renderGraph(entry.source, "json", "osage", {}, settings({}));
  const graph = JSON.parse(new TextDecoder().decode(bytes));
  const objects = graph.objects ?? [];
  expect(graph.bb).toBe(entry.bb);
  expect(objects.filter((o: { pos?: string }) => o.pos).map(
    ({ name, pos }: { name: string; pos: string }) => ({ name, pos })
  )).toEqual(entry.nodes.map(({ name, pos }) => ({ name, pos })));
  expect(objects.filter((o: { bb?: string }) => o.bb).map(
    ({ name, bb }: { name: string; bb: string }) => ({ name, bb })
  )).toEqual(entry.clusters);
  expect((graph.edges ?? []).map(({ tail, head }: { tail: number; head: number }) =>
    [objects[tail].name, objects[head].name])).toEqual(entry.edges);
});

test("root layout and graph defaults select osage", async () => {
  const source = reference.cases.find(entry => entry.name === "connected")!.source;
  const expected = await renderGraph(source, "plain", "osage", {}, settings({}));
  expect(await renderGraph(source, "plain", "dot", { graph: { layout: "osage" } }, settings({})))
    .toEqual(expected);
  expect(await renderGraph(source.replace("digraph G {", "digraph G {layout=osage;"),
    "plain", "neato", {}, settings({}))).toEqual(expected);
});

test("osage preserves graph and output limits", async () => {
  const source = reference.cases.find(entry => entry.name === "connected")!.source;
  for (const limits of [{ maxNodes: 2 }, { maxEdges: 1 }, { maxLayoutCost: 1 }, { maxOutputBytes: 1 }]) {
    await expect(renderGraph(source, "json", "osage", {}, settings({ limits })))
      .rejects.toThrow("limit exceeded");
  }
  const reason = new Error("cancelled");
  await expect(renderGraph(source, "json", "osage", {}, settings({}), AbortSignal.abort(reason)))
    .rejects.toBe(reason);
});

test("osage packing stops at its work budget and propagates owner refusal", async () => {
  const { osageGraph } = await import("./osage.js");
  const { parseDot, layoutGraph } = await import("@poe-code/graphviz-ast");
  const ast = parseDot('graph { packmode="graph"; a;b;c;d;e;f;g;h }');
  const graph = layoutGraph(ast);
  expect(() => osageGraph(ast, graph, { maxLayoutCost: 100 }))
    .toThrow("graph layout cost limit exceeded");
  const reason = new Error("owner refused memory");
  expect(() => osageGraph(ast, graph, {}, () => { throw reason; })).toThrow(reason);
  let checks = 0;
  expect(() => osageGraph(ast, graph, { checkBudget() {
    if (++checks === 30) throw reason;
  } })).toThrow(reason);
});

test("osage routes edges and keeps labelled nested cluster bounds", async () => {
  const source = 'digraph { label="Graph"; subgraph cluster_a { label="Outer"; subgraph cluster_b { label="Inner"; a;b } c } a->b; b->c }';
  const result = JSON.parse(new TextDecoder().decode(await renderGraph(source, "json", "osage", {}, settings({}))));
  const objects = result.objects;
  for (const cluster of objects.filter((o: { bb?: string }) => o.bb)) {
    const [left, bottom, right, top] = cluster.bb.split(",").map(Number);
    for (const id of cluster.nodes) {
      const [x, y] = objects[id].pos.split(",").map(Number);
      expect(x).toBeGreaterThan(left);
      expect(x).toBeLessThan(right);
      expect(y).toBeGreaterThan(bottom);
      expect(y).toBeLessThan(top);
    }
  }
  for (const edge of result.edges) expect(edge.pos).toBeTruthy();
});
