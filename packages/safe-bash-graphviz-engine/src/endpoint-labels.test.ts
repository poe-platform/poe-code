import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

test("charges endpoint label bytes for defaulted edge products before layout", async () => {
  const source = 'digraph { edge [headlabel="🦋🦋",taillabel="外部"]; { a; b } -> { c; d } }';
  // Four expanded edges each carry 14 UTF-8 bytes. The tiny budget must fail
  // before the deliberately overflowing font reaches the layout implementation.
  await expect(
    renderGraph(
      source,
      "svg",
      "dot",
      { edge: { labelfontsize: "1e308" } },
      settings({ limits: { maxOutputBytes: 55 } })
    )
  ).rejects.toThrow("endpoint label byte limit exceeded");
});

test("charges endpoint text work before layout", async () => {
  const source = `digraph { a -> b [headlabel="${"x".repeat(100)}"] }`;
  // Existing topology work is four units; the label adds 100 text bytes.
  await expect(
    renderGraph(source, "svg", "dot", {}, settings({ limits: { maxLayoutCost: 103 } }))
  ).rejects.toThrow("graph layout cost limit exceeded");
  await expect(
    renderGraph(source, "svg", "dot", {}, settings({ limits: { maxLayoutCost: 104 } }))
  ).resolves.toBeInstanceOf(Uint8Array);
});

test("dot renders qualified endpoint labels alongside the main label", async () => {
  const svg = new TextDecoder().decode(
    await renderGraph(
      "digraph { a -> b [label=MAIN,headlabel=HEAD,taillabel=TAIL,labelfontcolor=red,labelfontsize=18,labeldistance=3,labelangle=45] }",
      "svg",
      "dot",
      {},
      settings({})
    )
  );
  for (const label of ["HEAD", "TAIL", "MAIN"]) expect(svg).toContain(`>${label}</text>`);
  expect(svg).toContain('font-size="18" fill="#ff0000">HEAD</text>');
  expect(svg).toContain('font-size="14" fill="#000000">MAIN</text>');
  expect(svg).not.toContain("NaN");
  expect(svg).not.toContain("Infinity");
});

test("counts scoped defaults, explicit overrides and each edge in a chain", async () => {
  const source = `digraph {
    edge [headlabel="${"x".repeat(30)}"];
    subgraph inner { edge [taillabel="${"y".repeat(20)}"]; a -> b -> c [headlabel=""]; }
    d -> e
  }`;
  // 40 bytes in the chain plus 30 bytes outside: the tail default must not leak.
  await expect(
    renderGraph(source, "svg", "dot", {}, settings({ limits: { maxOutputBytes: 69 } }))
  ).rejects.toThrow("endpoint label byte limit exceeded");
  await expect(
    renderGraph(source, "svg", "dot", {}, settings({ limits: { maxOutputBytes: 70 } }))
  ).rejects.toThrow("output byte limit exceeded");
});
