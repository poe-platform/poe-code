import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test("dot retains normal and external node and edge labels", async () => {
  const source =
    'digraph { a [label=MAIN, xlabel="外部 🦋"]; a -> b [label="EDGE", xlabel=EXTERNAL] }';
  const output = await renderGraph(source, "svg", "dot", {}, settings({}));
  const svg = new TextDecoder().decode(output);
  for (const label of ["MAIN", "外部 🦋", "EDGE", "EXTERNAL"])
    expect(svg).toContain(`>${label}</text>`);
  expect(svg).not.toContain("NaN");
  expect(svg).not.toContain("Infinity");
  expect(
    await renderGraph(
      source,
      "svg",
      "dot",
      {},
      settings({ limits: { maxOutputBytes: output.length } })
    )
  ).toEqual(output);
  await expect(
    renderGraph(
      source,
      "svg",
      "dot",
      {},
      settings({ limits: { maxOutputBytes: output.length - 1 } })
    )
  ).rejects.toThrow("output byte limit exceeded");
});

test("external-label placement is charged to the existing work budget", async () => {
  const limits = settings({ limits: { maxLayoutCost: 1 } });
  await expect(renderGraph("digraph { a }", "svg", "dot", {}, limits)).resolves.toBeInstanceOf(
    Uint8Array
  );
  await expect(
    renderGraph("digraph { a [xlabel=EXTERNAL] }", "svg", "dot", {}, limits)
  ).rejects.toThrow("layout cost limit exceeded");
});
