import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test.each(["dot", "neato"])("%s reserves expanded labels and bounds their work", async (layout) => {
  const source = String.raw`digraph Named { label="\G"; a -> b [label="\T / \H / \E"] }`;
  const svg = new TextDecoder().decode(await renderGraph(source, "svg", layout, {}, settings({})));
  expect(svg).toContain(">Named</text>");
  expect(svg).toContain(">a / b / a-&gt;b</text>");
  const large = String.raw`digraph ${"W".repeat(30)} { edge [label="\G\G"]; a -> b -> c }`;
  await expect(
    renderGraph(large, "svg", layout, {}, settings({ limits: { maxLayoutCost: 100 } }))
  ).rejects.toThrow("graph layout cost limit exceeded");
  await expect(
    renderGraph(large, "svg", layout, {}, settings({ limits: { maxOutputBytes: 100 } }))
  ).rejects.toThrow("output byte limit exceeded");
});
