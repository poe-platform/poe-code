import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const source = (marker: string, attributes = "") =>
  `digraph G { a[pos="0,0"]; b[pos="180,30"]; a->b [${attributes} pos="${marker} 30,10 70,20 110,30 140,25"]; }`;

async function render(marker: string, format = "json", attributes = "", invertY = false) {
  return new TextDecoder().decode(await renderGraph(
    source(marker, attributes), format, "neato", {}, settings({}), undefined, invertY, 2
  ));
}

type Operation = { op: string; points: number[][] };

// Recorded Graphviz 16.1.3 nop2: changing only e,150,25 to e,140,35
// turns the head from right to up; the four cubic points stay unchanged.
test.each([false, true])("retained JSON arrow follows its end marker (invertY=%s)", async (invertY) => {
  const graphs = await Promise.all(["e,150,25", "e,140,35"].map(async marker =>
    JSON.parse(await render(marker, "json", "", invertY))));
  const curves: number[][][] = [];
  for (const [index, graph] of graphs.entries()) {
    const edge = graph.edges[0];
    const curve = edge._draw_.find((op: Operation) => op.op === "b").points as number[][];
    const polygon = edge._hdraw_.find((op: Operation) => op.op === "P").points as number[][];
    const [tip, left, right] = polygon;
    const dx = tip![0]! - (left![0]! + right![0]!) / 2;
    const dy = tip![1]! - (left![1]! + right![1]!) / 2;
    expect(dx).toBeCloseTo(index === 0 ? 10 : 0, 2);
    expect(dy).toBeCloseTo(index === 0 ? 0 : invertY ? -10 : 10, 2);
    const origin = graph.objects[0].pos.split(",").map(Number);
    curves.push(curve.map(p => [p[0]! - origin[0], (p[1]! - origin[1]) * (invertY ? -1 : 1)]));
  }
  expect(curves[1]).toEqual(curves[0]);
  for (const [index, point] of [[30, 10], [70, 20], [110, 30], [140, 25]].entries()) {
    expect(curves[0]![index]![0]).toBeCloseTo(point[0]!, 2);
    expect(curves[0]![index]![1]).toBeCloseTo(point[1]!, 2);
  }
});

test("SVG changes only the head geometry and plain retains the cubic", async () => {
  const right = await render("e,150,25", "svg");
  const up = await render("e,140,35", "svg");
  const head = (svg: string) => svg.split('<g class="arrowhead">')[1]!.split("</g>")[0]!;
  expect(head(right)).not.toBe(head(up));
  expect(right.replace(head(right), "")).toBe(up.replace(head(up), ""));
  expect(await render("e,150,25", "plain")).toBe(await render("e,140,35", "plain"));
});
