import { expect, test } from "vitest";
import { renderGraph } from "./render.js";
import { settings } from "./common.js";

test("wedged SVG paths retain finite filled curves in Graphviz JSON", async () => {
  const source = 'digraph { a [shape=ellipse,label="",style=wedged,fillcolor="red:blue"] }';
  const json = JSON.parse(new TextDecoder().decode(await renderGraph(source, "json", "dot", {}, settings({}))));
  const curves = json.objects[0]._draw_.filter((operation: { op: string }) => operation.op === "B");
  expect(curves).toHaveLength(2);
  for (const curve of curves) {
    expect(curve.points.length).toBeGreaterThanOrEqual(4);
    expect(curve.points.flat().every((value: unknown) => typeof value === "number" && Number.isFinite(value))).toBe(true);
  }
});
