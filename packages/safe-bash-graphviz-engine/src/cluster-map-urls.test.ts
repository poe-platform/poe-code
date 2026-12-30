import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const formats = ["cmap", "cmapx", "cmapx_np", "imap", "imap_np", "ismap"];

// Graphviz 16.1.3 destinations; region counts and coordinates depend on layout.
test.each(formats)("%s expands G to the owning cluster name", async (format) => {
  const output = new TextDecoder().decode(
    await renderGraph(
      String.raw`digraph G { subgraph cluster_one { URL="/cluster/\G"; a } }`,
      format,
      "dot",
      {},
      settings({})
    )
  );
  expect(output).toContain("/cluster/cluster_one");
  expect(output).not.toContain("/cluster/G");
});

test.each(formats)("%s preserves cluster ownership through nesting and aliases", async (format) => {
  for (const attribute of ["URL", "href"]) {
    for (const layout of ["dot", "neato"]) {
      const source = String.raw`digraph Renamed {
        subgraph cluster_outer {
          ${attribute}="/outer/\G"; label="Outer label"; id="outer-id";
          subgraph cluster_inner {
            ${attribute}="/inner/\G"; label="Inner label"; id="inner-id";
            a [${attribute}="/node/\G/\N/\L", label="Stop"];
          }
          b;
        }
      }`;
      const output = new TextDecoder().decode(
        await renderGraph(source, format, layout, {}, settings({}))
      );
      expect(output).toContain("/outer/cluster_outer");
      expect(output).toContain("/inner/cluster_inner");
      expect(output).toContain("/node/Renamed/a/Stop");
      expect(output).not.toMatch(/\/(?:outer|inner)\/Renamed/);
    }
  }
});

test.each(["cmap", "cmapx", "cmapx_np"])(
  "%s keeps the root graph substitution separate from its cluster",
  async (format) => {
    const output = new TextDecoder().decode(
      await renderGraph(
        String.raw`digraph Root { URL="/graph/\G"; subgraph cluster_one { URL="/cluster/\G"; a } }`,
        format,
        "dot",
        {},
        settings({})
      )
    );
    expect(output).toContain('href="/graph/Root"');
    expect(output).toContain('href="/cluster/cluster_one"');
  }
);

test.each(formats)("%s budgets expanded cluster URLs and preserves cancellation", async (format) => {
  const source = String.raw`digraph G { subgraph cluster_longer_name { URL="/cluster/\G"; a } }`;
  const output = await renderGraph(source, format, "dot", {}, settings({}));
  await expect(
    renderGraph(source, format, "dot", {}, settings({ limits: { maxOutputBytes: output.length - 1 } }))
  ).rejects.toThrow("output byte limit exceeded");
  expect(
    await renderGraph(source, format, "dot", {}, settings({ limits: { maxOutputBytes: output.length } }))
  ).toEqual(output);
  const reason = new Error("cancel cluster map");
  await expect(
    renderGraph(source, format, "dot", {}, settings({}), AbortSignal.abort(reason))
  ).rejects.toBe(reason);
});
