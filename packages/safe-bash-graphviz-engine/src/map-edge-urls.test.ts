import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

const source = String.raw`digraph Places { a -> b [URL="/\G/\T/\H/\E/\L",label="road"] }`;

// Recorded Graphviz 16.1.3 (@viz-js/viz 3.32.0) URLs, independent of layout coordinates.
test.each(["cmap", "cmapx", "cmapx_np", "imap", "imap_np", "ismap"])(
  "%s substitutes edge identity and label in every linked region",
  async (format) => {
    for (const directed of [true, false]) {
      const input = directed ? source : source.replace("digraph", "graph").replace("->", "--");
      const output = new TextDecoder().decode(
        await renderGraph(input, format, "neato", {}, settings({}))
      );
      const expected = `/Places/a/b/a${directed ? (format.startsWith("cmap") ? "-&gt;" : "->") : "--"}b/road`;
      const regions = output.split("\n").filter((line) => line.includes("/Places/"));
      expect(regions.length).toBeGreaterThan(0);
      for (const region of regions)
        expect(region).toContain(
          format.startsWith("cmap") ? `href="${expected}"` : ` ${expected} `
        );
    }
  }
);

test("endpoint, label and edge overrides expand the owning edge label", async () => {
  const output = new TextDecoder().decode(
    await renderGraph(
      String.raw`digraph Places { a -> b [label="road",headlabel="arrival",taillabel="departure",URL="/fallback",headURL="/head/\T/\H/\E/\L",tailhref="/tail/\T/\H/\E/\L",labelURL="/label/\T/\H/\E/\L",edgehref="/edge/\T/\H/\E/\L"] }`,
      "cmapx",
      "neato",
      {},
      settings({})
    )
  );
  for (const kind of ["head", "tail", "label", "edge"])
    expect(output).toContain(`href="/${kind}/a/b/a-&gt;b/road"`);
  expect(output).not.toContain("/fallback");
  expect(output).toContain('title="arrival"');
  expect(output).toContain('title="departure"');
});

test("unlabelled edges expand L to empty while node and graph substitutions remain intact", async () => {
  const output = new TextDecoder().decode(
    await renderGraph(
      String.raw`digraph Places { URL="/graph/\G"; a [label="Stop",URL="/node/\G/\N/\L"]; a -> b [URL="/edge/\G/\T/\H/\E/\L"] }`,
      "cmapx",
      "neato",
      {},
      settings({})
    )
  );
  expect(output).toContain('href="/graph/Places"');
  expect(output).toContain('href="/node/Places/a/Stop"');
  const edges = output.split("\n").filter((line) => line.includes("/edge/"));
  expect(edges.length).toBeGreaterThan(0);
  for (const edge of edges) expect(edge).toContain('href="/edge/Places/a/b/a-&gt;b/"');
});

test("edge substitutions are escaped by the selected map serializer", async () => {
  const input = String.raw`digraph Places { "a & b" -> "c<d" [URL="/\T/\H/\E/\L",label="road & rail"] }`;
  for (const format of ["cmapx", "imap"]) {
    const output = new TextDecoder().decode(
      await renderGraph(input, format, "neato", {}, settings({}))
    );
    expect(output).toContain(
      format === "cmapx"
        ? 'href="/a &amp; b/c&lt;d/a &amp; b-&gt;c&lt;d/road &amp; rail"'
        : " /a%20&%20b/c<d/a%20&%20b->c<d/road%20&%20rail "
    );
  }
});

test("expanded edge maps retain DPI, byte limits and cancellation", async () => {
  const render = (dpi: number, maxOutputBytes?: number, signal?: AbortSignal) =>
    renderGraph(
      source.replace("{", `{ dpi=${dpi};`),
      "cmapx",
      "neato",
      {},
      settings({ limits: { ...(maxOutputBytes === undefined ? {} : { maxOutputBytes }) } }),
      signal
    );
  const normal = await render(72);
  const scaled = await render(144);
  const coordinates = (bytes: Uint8Array) =>
    new TextDecoder()
      .decode(bytes)
      .split('coords="')
      .slice(1)
      .flatMap((region) => region.split('"')[0]!.split(",").map(Number));
  const before = coordinates(normal),
    after = coordinates(scaled);
  expect(after).toHaveLength(before.length);
  after.forEach((value, i) => expect(Math.abs(value - 2 * before[i]!)).toBeLessThanOrEqual(1));
  await expect(render(72, normal.length - 1)).rejects.toThrow("output byte limit exceeded");
  expect(await render(72, normal.length)).toEqual(normal);
  const reason = new Error("cancel edge map");
  await expect(render(72, undefined, AbortSignal.abort(reason))).rejects.toBe(reason);
});
