import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { layoutCommand, renderGraph, settings } from "./index.js";

const nodes = 'a [pos="2,3!"]; b [pos="7,5!"]; a -- b;';
const source = `graph { notranslate=true; ${nodes} }`;
const render = async (input: string, format: string, invertY = false, noLayout = 0) =>
  new TextDecoder().decode(
    await renderGraph(input, format, "neato", {}, settings({}), undefined, invertY, noLayout)
  );

// Recorded @viz-js/viz Graphviz 16.1.3 coordinates, with no reference runtime in tests.
test.each(["json", "json0"])("%s preserves the untransformed neato origin", async (format) => {
  const graph = JSON.parse(await render(source, format));
  expect(graph.objects.map((node: { pos: string }) => node.pos)).toEqual(["-180,-72", "180,72"]);
  const bounds = graph.bb.split(",").map(Number);
  expect(bounds[0]).toBeLessThan(-180);
  expect(bounds[1]).toBeLessThan(-72);
  expect(bounds[2]).toBeGreaterThan(180);
  expect(bounds[3]).toBeGreaterThan(72);
  if (format === "json") {
    expect(
      graph.objects[0]._draw_.find((op: { op: string }) => op.op === "e").rect.slice(0, 2)
    ).toEqual([-180, -72]);
    expect(graph.objects[1]._ldraw_.find((op: { op: string }) => op.op === "T").pt[0]).toBe(180);
    expect(
      graph.edges[0]._draw_.find((op: { op: string }) => op.op === "b").points[0][0]
    ).toBeLessThan(0);
  }
});
test.each(["plain", "plain-ext"])(
  "%s reports the recorded coordinates in inches",
  async (format) => {
    const output = await render(source, format);
    expect(
      output
        .split("\n")
        .filter((line) => line.startsWith("node "))
        .map((line) => line.split(" ").slice(2, 4))
    ).toEqual([
      ["-2.5", "-1"],
      ["2.5", "1"]
    ]);
  }
);
test("default and false retain translated coordinates", async () => {
  const normal = JSON.parse(await render(`graph { ${nodes} }`, "json"));
  const disabled = JSON.parse(await render(`graph { notranslate=false; ${nodes} }`, "json"));
  expect(disabled.objects).toEqual(normal.objects);
  expect(disabled.edges).toEqual(normal.edges);
  expect(disabled.bb).toBe(normal.bb);
  expect(
    normal.objects.every((node: { pos: string }) =>
      node.pos.split(",").every((value) => Number(value) > 0)
    )
  ).toBe(true);
});
test("coordinate inversion and no-layout point input retain their origins", async () => {
  const inverted = JSON.parse(await render(source, "json", true));
  expect(inverted.objects.map((node: { pos: string }) => node.pos)).toEqual(["-180,72", "180,-72"]);
  const placed = JSON.parse(await render(source, "json", false, 1));
  expect(placed.objects.map((node: { pos: string }) => node.pos)).toEqual(["2,3", "7,5"]);
});
test("SVG keeps both node shapes inside its visible canvas", async () => {
  const svg = parseXml(await render(source, "svg"));
  expect(await render(source, "svg")).toBe(await render(`graph { ${nodes} }`, "svg"));
  const attr = (element: XmlElement, name: string) =>
    element.attributes.find((a) => a.name === name)!.value;
  const [, , width, height] = attr(svg, "viewBox").split(" ").map(Number);
  const ellipses: XmlElement[] = [];
  const visit = (element: XmlElement) => {
    if (element.name === "ellipse") ellipses.push(element);
    element.children.forEach(visit);
  };
  visit(svg);
  expect(ellipses).toHaveLength(2);
  for (const ellipse of ellipses) {
    const x = Number(attr(ellipse, "cx")),
      y = Number(attr(ellipse, "cy"));
    const rx = Number(attr(ellipse, "rx")),
      ry = Number(attr(ellipse, "ry"));
    expect(x - rx).toBeGreaterThanOrEqual(0);
    expect(y - ry).toBeGreaterThanOrEqual(0);
    expect(x + rx).toBeLessThanOrEqual(width!);
    expect(y + ry).toBeLessThanOrEqual(height!);
  }
});
test("memory filesystem command honors the CLI attribute and retains limits", async () => {
  let stdout = "";
  const result = await layoutCommand("neato", {}).execute({
    command: "neato",
    args: createCommandArguments(["-Tjson", "-Gnotranslate"]).args,
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource(`graph { ${nodes} }`),
    stdout: {
      async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: { async write() {} }
  });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(stdout).objects[0].pos).toBe("-180,-72");
  await expect(
    renderGraph(source, "json", "neato", {}, settings({ limits: { maxOutputBytes: 20 } }))
  ).rejects.toThrow("byte limit");
  await expect(
    renderGraph(source, "json", "neato", {}, settings({ limits: { maxLayoutCost: 1 } }))
  ).rejects.toThrow("layout cost limit");
});

test.each(["dot", "xdot"])("%s agrees with JSON coordinate reports", async (format) => {
  const text = await render(source, format);
  expect(text).toContain('"pos"="-180,-72"');
  expect(text).toContain('"pos"="180,72"');
});
test("-n2 retains spline markers and label coordinates without translation", async () => {
  const input =
    'digraph { notranslate=true; a [pos="2,3"]; b [pos="70,50"]; a -> b [label="edge", lp="20,30", pos="e,70,50 2,3 20,10 40,30 60,40"]; }';
  const graph = JSON.parse(await render(input, "json", false, 2));
  expect(graph.objects.map((node: { pos: string }) => node.pos)).toEqual(["2,3", "70,50"]);
  expect(graph.edges[0].pos).toBe("e,70,50 2,3 20,10 40,30 60,40");
  expect(graph.edges[0].lp).toBe("20,30");
  expect(graph.edges[0]._draw_.find((op: { op: string }) => op.op === "b").points).toEqual([
    [2, 3],
    [20, 10],
    [40, 30],
    [60, 40]
  ]);
});
