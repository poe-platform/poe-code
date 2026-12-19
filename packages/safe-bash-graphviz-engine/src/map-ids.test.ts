import { expect, test } from "vitest";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { renderGraph, settings } from "./index.js";

const attributes = (element: XmlElement) =>
  Object.fromEntries(element.attributes.map(({ name, value }) => [name, value]));

// ID expectations recorded with Graphviz 16.1.3 (@viz-js/viz 3.32.0).
// Layout coordinates are deliberately independent of the reference renderer.
const cases = [
  ['a[shape=box,id="first",URL="/a",label="Alpha",target="win"]', "/a", "first"],
  ['a[shape=box,URL="/a"]', "/a", "node1"],
  ['a[style=invis,URL="/hidden"]; b[URL="/b"]', "/b", "node2"],
  ['a->b[edgeURL="/road"]', "/road", "edge1"],
  ['a->b[label="Route",labelURL="/label"]', "/label", "edge1-label"],
  ['subgraph cluster_1 { URL="/cluster"; a }', "/cluster", "clust1"],
  ['graph[URL="/home"]; a', "/home", "graph0"]
] as const;

for (const format of ["cmap", "cmapx", "cmapx_np"]) {
  test.each(cases)(`${format} preserves region identity: %s`, async (body, href, id) => {
    const output = new TextDecoder().decode(
      await renderGraph(`digraph Places { ${body} }`, format, "neato", {}, settings({}))
    );
    const areas = output.split("\n").filter((line) => line.startsWith("<area "));
    const region = areas
      .map((line) => parseXml(line.endsWith("/>") ? line : line.slice(0, -1) + " />"))
      .map(attributes)
      .find((area) => area.href === href);
    expect(region?.id).toBe(id);
    expect(output.includes('<map id="Places" name="Places">')).toBe(format !== "cmap");
  });
}

test("explicit IDs are escaped and edge label IDs retain their own suffixes", async () => {
  const source =
    'digraph Places { graph[id="whole",URL="/home"]; subgraph cluster_1 { id="group"; URL="/cluster"; a[id="a&<>\\"",URL="/a"] } a->b[id="route",edgeURL="/edge",headURL="/head",tailURL="/tail",label="Route",labelURL="/label"] }';
  const output = new TextDecoder().decode(
    await renderGraph(source, "cmapx", "neato", {}, settings({}))
  );
  const map = parseXml(output);
  expect(attributes(map).id).toBe("Places");
  const ids = Object.fromEntries(map.children.map(attributes).map((area) => [area.href, area.id]));
  expect(ids).toMatchObject({
    "/home": "whole",
    "/cluster": "group",
    "/a": 'a&<>"',
    "/edge": "route",
    "/head": "route-headlabel",
    "/tail": "route-taillabel",
    "/label": "route-label"
  });
  expect(output).toContain('id="a&amp;&lt;&gt;&quot;"');
});

test("IDs survive DPI changes and are counted in output limits", async () => {
  for (const dpi of [72, 144]) {
    const source = `graph Places { dpi=${dpi}; a[id="é",URL="/a",shape=box] }`;
    const bytes = await renderGraph(source, "cmapx", "neato", {}, settings({}));
    const area = attributes(parseXml(new TextDecoder().decode(bytes)).children[0]!);
    expect(area.id).toBe("é");
    const [left, , right] = area.coords!.split(",").map(Number);
    expect(right! - left!).toBe((54 * dpi) / 72);
    await expect(
      renderGraph(
        source,
        "cmapx",
        "neato",
        {},
        settings({ limits: { maxOutputBytes: bytes.length - 1 } })
      )
    ).rejects.toThrow("output byte limit exceeded");
    expect(
      await renderGraph(
        source,
        "cmapx",
        "neato",
        {},
        settings({ limits: { maxOutputBytes: bytes.length } })
      )
    ).toEqual(bytes);
    const reason = new Error("cancel map");
    await expect(
      renderGraph(source, "cmapx", "neato", {}, settings({}), AbortSignal.abort(reason))
    ).rejects.toBe(reason);
  }
});
