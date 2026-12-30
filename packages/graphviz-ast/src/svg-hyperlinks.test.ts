import { expect, test } from "vitest";
import { layoutGraph, parseDot, renderSvg, serializeDot } from "./index.js";
import { parseXml } from "./xml.js";
import { decodeEntities } from "./metrics.js";
import reference from "./fixtures/svg-hyperlinks.json" with { type: "json" };

function destinations(svg: string): string[] {
  const result = new Set<string>();
  const visit = (element: ReturnType<typeof parseXml>) => {
    if (element.name === "a") result.add(decodeEntities(element.attributes.href!));
    for (const child of element.children) if (typeof child !== "string") visit(child);
  };
  visit(parseXml(svg));
  return [...result].sort();
}

// Unique decoded destinations recorded with Graphviz 16.1.3 (@viz-js/viz 3.32.0).
test.each(reference)("SVG hyperlink identities: $id", ({ source, hrefs }) => {
  const ast = parseDot(source);
  const original = structuredClone(ast);
  const layout = layoutGraph(ast);
  const before = structuredClone(layout);
  expect(destinations(renderSvg(layout))).toEqual(hrefs);
  expect(renderSvg(layout)).toBe(renderSvg(layoutGraph(parseDot(serializeDot(ast)))));
  expect(ast).toEqual(original);
  expect(layout).toEqual(before);
});

test("expands once, escapes XML and preserves targets and visible primitives", () => {
  const source = String.raw`graph "G&" { "a\N" -- b [URL="/\G/\T/\H/\E/\L/\\E", label="A&B", target="_blank", dir=both]; }`;
  const layout = layoutGraph(parseDot(source));
  const linked = renderSvg(layout);
  expect(destinations(linked)).toEqual([String.raw`/G&/a\N/b/a\N--b/A&B/\E`]);
  expect(linked).toContain('target="_blank"');
  expect(linked).toContain("/G&amp;/");
  delete layout.edges[0]!.attributes.URL;
  expect(linked.replace(/<a [^>]*>|<\/a>/g, "")).toBe(renderSvg(layout));
});

test("bounds expanded hyperlinks and checks the owner during expansion", () => {
  const layout = layoutGraph(parseDot(String.raw`digraph "${"🦋".repeat(100)}" { a [label="", URL="${String.raw`\G`.repeat(2000)}"] }`));
  expect(() => renderSvg(layout, 10_000)).toThrow("output byte limit exceeded");
  const reason = new Error("stop hyperlink expansion");
  let calls = 0;
  expect(() => renderSvg(layout, undefined, () => { if (++calls === 20) throw reason; })).toThrow(reason);
});

test("charges expanded UTF-8 hyperlinks at the exact output boundary", () => {
  const layout = layoutGraph(parseDot(String.raw`digraph { 雪 [URL="/\N", label=""] }`));
  const output = renderSvg(layout);
  const size = new TextEncoder().encode(output).length;
  expect(renderSvg(layout, size)).toBe(output);
  expect(() => renderSvg(layout, size - 1)).toThrow("output byte limit exceeded");
});
