import { parseDot } from "@poe-code/graphviz-ast";
import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const source =
  'digraph G { node [shape=box,fixedsize=true,width=1,height=.5,label=""]; a -> b; b -> c; }';

test("gv emits attributed DOT with the recorded upstream graph semantics", async () => {
  const bytes = await renderGraph(source, "gv", "dot", {}, settings({}));
  expect(bytes).toEqual(await renderGraph(source, "dot", "dot", {}, settings({})));
  const graph = parseDot(new TextDecoder().decode(bytes));
  // Recorded with @viz-js/viz 3.32.0 (Graphviz 16.1.3): gv and dot return
  // identical attributed DOT. Coordinates depend on the selected layout engine.
  expect(graph).toMatchObject({ id: "G", directed: true, strict: false });
  expect(graph.statements).toContainEqual(
    expect.objectContaining({
      kind: "attributes",
      target: "graph",
      attributes: expect.objectContaining({ bb: expect.any(String) })
    })
  );
  const nodes = graph.statements.filter((statement) => statement.kind === "node");
  expect(nodes.map((node) => node.node.id)).toEqual(["a", "b", "c"]);
  for (const node of nodes) {
    expect(node.attributes).toMatchObject({
      shape: "box",
      fixedsize: "true",
      label: "",
      pos: expect.any(String)
    });
    expect(Number(node.attributes.width)).toBe(1);
    expect(Number(node.attributes.height)).toBe(0.5);
    expect(node.attributes).not.toHaveProperty("_draw_");
  }
  const edges = graph.statements.filter((statement) => statement.kind === "edge");
  expect(edges.map((edge) => edge.endpoints)).toEqual([
    [{ id: "a" }, { id: "b" }],
    [{ id: "b" }, { id: "c" }]
  ]);
  for (const edge of edges) expect(edge.attributes.pos).toEqual(expect.any(String));
  expect(await renderGraph(source, "canon", "dot", {}, settings({}))).not.toEqual(bytes);
});

test("gv retains neato positioning and coordinate inversion", async () => {
  const input = 'graph { a [pos="10,20!"]; b [pos="80,60!"]; a -- b }';
  for (const invertY of [false, true]) {
    expect(
      await renderGraph(input, "gv", "neato", {}, settings({}), undefined, invertY, 2)
    ).toEqual(await renderGraph(input, "dot", "neato", {}, settings({}), undefined, invertY, 2));
  }
});
