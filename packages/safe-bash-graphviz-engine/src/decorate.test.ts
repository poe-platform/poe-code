import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test("dot renders decorated labels with the selected output budget", async () => {
  const source = 'digraph { a -> b [label="X",decorate=true] }';
  const output = await renderGraph(source, "svg", "dot", {}, settings({}));
  const svg = new TextDecoder().decode(output);
  expect(svg).toContain("<polyline");
  expect(svg).toContain(">X</text>");
  expect(await renderGraph(source, "svg", "dot", {}, settings({ limits: { maxOutputBytes: output.length } }))).toEqual(output);
  await expect(renderGraph(source, "svg", "dot", {}, settings({ limits: { maxOutputBytes: output.length - 1 } })))
    .rejects.toThrow("output byte limit exceeded");
  expect(new TextDecoder().decode(await renderGraph(source.replace("true", "false"), "svg", "dot", {}, settings({}))))
    .not.toContain("<polyline");
});
