import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { layoutCommand, renderGraph, settings } from "./index.js";

const source = (x: number, label = '"long chart label"', attributes = "") =>
  `digraph G { a[pos="0,0"]; b[pos="180,30"]; a->b [pos="e,150,25 30,10 70,20 110,30 140,25",label=${label},lp="${x},103" ${attributes}]; }`;

async function run(input: string, format = "svg") {
  let stdout = "", stderr = "";
  const result = await layoutCommand("neato", {}).execute({
    command: "neato",
    args: createCommandArguments(["-n2", `-T${format}`]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  return stdout;
}

const attr = (element: XmlElement, name: string) =>
  element.attributes.find((attribute) => attribute.name === name)!.value;

// Graphviz 16.1.3 nop2 keeps labels at these supplied offsets inside the canvas.
test.each([
  [-100, '"long chart label"', ""],
  [90, '"long chart label"', ""],
  [260, '"long chart label"', ""],
  [-100, String.raw`"left aligned\lright\r"`, 'fontsize=24'],
  [260, String.raw`"left aligned\lright\r"`, 'fontname="Courier" fontsize=20'],
  [-100, '<<TABLE><TR><TD>long HTML label</TD></TR></TABLE>>', ""],
  [260, String.raw`"\T to \H in \G"`, ""]
] as const)("retained label at x=%s (%s) fits both canvas edges", async (x, labelText, attributes) => {
  const input = source(x, labelText, attributes);
  const svg = parseXml(await run(input));
  const [left, , width] = attr(svg, "viewBox").split(" ").map(Number);
  const text: XmlElement[] = [];
  const visit = (element: XmlElement) => {
    if (element.name === "text") text.push(element);
    element.children.forEach(visit);
  };
  visit(svg);
  expect(text.length).toBeGreaterThanOrEqual(3);
  for (const element of text) {
    const anchor = attr(element, "text-anchor");
    const length = Number(attr(element, "textLength"));
    const start = Number(attr(element, "x")) - (anchor === "middle" ? length / 2 : anchor === "end" ? length : 0);
    expect(start).toBeGreaterThanOrEqual(left!);
    expect(start + length).toBeLessThanOrEqual(left! + width!);
  }
  const graph = JSON.parse(await run(input, "json"));
  const a = graph.objects[0].pos.split(",").map(Number);
  const b = graph.objects[1].pos.split(",").map(Number);
  const label = graph.edges[0].lp.split(",").map(Number);
  expect(b[0] - a[0]).toBeCloseTo(180, 2);
  expect(b[1] - a[1]).toBeCloseTo(30, 2);
  expect(label[0] - a[0]).toBeCloseTo(x, 2);
  expect(label[1] - a[1]).toBeCloseTo(103, 2);
  const marker = graph.edges[0].pos.split(" ")[0].split(",");
  expect(marker[0]).toBe("e");
  expect(Number(marker[1]) - a[0]).toBeCloseTo(150, 2);
  expect(Number(marker[2]) - a[1]).toBeCloseTo(25, 2);
});

test("retained label bounds preserve layout and output limits", async () => {
  for (const limits of [{ maxLayoutCost: 1 }, { maxOutputBytes: 20 }]) {
    await expect(renderGraph(source(-100), "svg", "neato", {}, settings({ limits }), undefined, false, 2))
      .rejects.toThrow("limit");
  }
});
