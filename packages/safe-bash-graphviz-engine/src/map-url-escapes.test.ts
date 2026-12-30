import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

// Decoded destinations recorded with Graphviz 16.1.3 (@viz-js/viz 3.32.0).
const cases: [string, string][] = [
  [String.raw`digraph G { a [URL="/literal/\\N"] }`, String.raw`/literal/\N`],
  [String.raw`digraph G { a [URL="/literal/\N"] }`, "/literal/a"],
  ['digraph G { a [URL="/plain/a?x=1&y=2"] }', "/plain/a?x=1&y=2"]
];

test.each(["cmap", "cmapx", "cmapx_np", "imap", "imap_np", "ismap"])(
  "%s distinguishes literal URL placeholders from active substitutions",
  async (format) => {
    for (const [source, destination] of cases) {
      const output = await renderGraph(source, format, "dot", {}, settings({}));
      const text = new TextDecoder().decode(output);
      const hrefs = format.startsWith("cmap")
        ? [...text.matchAll(/href="([^"]*)"/g)].map((match) => match[1]!.replaceAll("&amp;", "&"))
        : text.split("\n").filter((line) => /^(poly|rect|circle|rectangle) /.test(line))
          .map((line) => format === "ismap" ? line.split(" ")[3] : line.split(" ")[1]);
      expect([...new Set(hrefs)]).toEqual([destination]);
      expect(await renderGraph(source, format, "dot", {}, settings({ limits: { maxOutputBytes: output.length } }))).toEqual(output);
      await expect(renderGraph(source, format, "dot", {}, settings({ limits: { maxOutputBytes: output.length - 1 } }))).rejects.toThrow("output byte limit exceeded");
    }
  }
);

test("paired escapes and substituted names are consumed only once", async () => {
  const source = String.raw`digraph G { "a\N" [URL="/\\\N/\\\\N"]; b [href="/literal/\\N"] }`;
  const output = new TextDecoder().decode(await renderGraph(source, "cmapx", "dot", {}, settings({})));
  expect(output).toContain(String.raw`href="/\a\N/\\N"`);
  expect(output).toContain(String.raw`href="/literal/\N"`);
});

test.each(["cmapx", "imap"])("%s expands graph and edge URLs in one pass", async (format) => {
  const source = String.raw`digraph G { URL="/graph/\\G/\G"; a -> b [label="road",headlabel="arrival",taillabel="departure",headURL="/head/\\H/\H",tailhref="/tail/\\T/\T",labelURL="/label/\\L/\L",edgehref="/edge/\\E/\E"] }`;
  const output = new TextDecoder().decode(await renderGraph(source, format, "dot", {}, settings({})));
  for (const href of [String.raw`/graph/\G/G`, String.raw`/head/\H/b`, String.raw`/tail/\T/a`, String.raw`/label/\L/road`, String.raw`/edge/\E/a->b`])
    expect(output).toContain(format === "cmapx" ? `href="${href.replaceAll(">", "&gt;")}"` : ` ${href}`);
});
