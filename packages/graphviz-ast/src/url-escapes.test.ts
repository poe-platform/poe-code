import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg, serializeDot } from "./index.js";

test.each(["URL", "href", "url", "edgeURL", "edgehref", "headURL", "headhref", "tailURL", "tailhref", "labelURL", "labelhref"])(
  "%s retains active and literal escapes through DOT round trips",
  (attribute) => {
    const url = String.raw`/\N/\\N/\\\N/\\\\N`;
    const graph = parseDot(`digraph { a [${attribute}="${url}"] }`);
    const node = graph.statements[0]!;
    if (node.kind !== "node") throw new Error("expected a node");
    expect(node.attributes[attribute]).toBe(url);
    expect(parseDot(serializeDot(graph))).toEqual(graph);
  }
);

test("SVG keeps escaped literal URL placeholders after parsing", () => {
  const graph = parseDot(String.raw`digraph G { a [URL="/literal/\\N"]; b [href="/plain?x=1&y=2"]; c [URL="/literal/\\\\N"] }`);
  const output = renderSvg(layoutGraph(graph));
  expect(output).toContain(String.raw`href="/literal/\N"`);
  expect(output).toContain('href="/plain?x=1&amp;y=2"');
  expect(output).toContain(String.raw`href="/literal/\\N"`);
});
