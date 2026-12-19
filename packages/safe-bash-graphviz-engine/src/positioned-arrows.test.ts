import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseXml, type XmlElement } from "@poe-code/xml-ast";
import { layoutCommand } from "./index.js";

async function run(pos: string, format: string, attributes = "", maxOutputBytes?: number) {
  let stdout = "", stderr = "";
  const result = await layoutCommand("neato", maxOutputBytes === undefined ? {} : { limits: { maxOutputBytes } }).execute({
    command: "neato",
    args: createCommandArguments(["-n2", `-T${format}`]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource(`digraph G { a[pos="0,0"]; b[pos="180,30"]; a->b [pos="${pos}" ${attributes}]; }`),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  return { ...result, stdout, stderr };
}

const curve = "30,10 70,20 110,30 140,25";
const second = "30,10 70,70 110,70 140,25";
// Recorded with @viz-js/viz 3.32.0, Graphviz 16.1.3 nop2.
const cases = [
  { name: "unmarked single", pos: curve, tips: [] },
  { name: "unmarked double", pos: `${curve};${second}`, tips: [] },
  { name: "marked single", pos: `e,150,25 ${curve}`, tips: [[150, 25]] },
  { name: "marked double", pos: `e,150,25 ${curve};e,140,35 ${second}`, tips: [[150, 25], [140, 35]] },
  { name: "mixed", pos: `e,150,25 ${curve};${second}`, tips: [[150, 25]] }
];

test.each(cases)("SVG retains $name arrow presence", async ({ pos, tips }) => {
  const result = await run(pos, "svg");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const arrows: XmlElement[] = [];
  const visit = (element: XmlElement) => {
    if (element.attributes.some(a => a.name === "class" && a.value === "arrowhead")) arrows.push(element);
    element.children.forEach(visit);
  };
  visit(parseXml(result.stdout));
  expect(arrows).toHaveLength(tips.length);
});

test.each(cases)("JSON retains $name arrows at their markers", async ({ pos, tips }) => {
  const result = await run(pos, "json");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const graph = JSON.parse(result.stdout);
  const origin = graph.objects[0].pos.split(",").map(Number);
  const polygons = (graph.edges[0]._hdraw_ ?? []).filter((op: { op: string }) => op.op === "P");
  expect(polygons).toHaveLength(tips.length);
  tips.forEach(([x, y], index) => {
    expect(polygons[index].points[0][0] - origin[0]).toBeCloseTo(x!, 2);
    expect(polygons[index].points[0][1] - origin[1]).toBeCloseTo(y!, 2);
  });
  expect(graph.edges[0]._draw_.filter((op: { op: string }) => op.op === "b")).toHaveLength(pos.split(";").length);
});

test("retained tail markers use their own spline start", async () => {
  const result = await run(`s,20,10 ${curve};s,20,20 ${second}`, "json", "dir=both");
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const graph = JSON.parse(result.stdout);
  const origin = graph.objects[0].pos.split(",").map(Number);
  const edge = graph.edges[0];
  expect(edge._hdraw_).toBeUndefined();
  const polygons = edge._tdraw_.filter((op: { op: string }) => op.op === "P");
  expect(polygons).toHaveLength(2);
  polygons.forEach((polygon: { points: number[][] }, index: number) => {
    expect(polygon.points[0]![0]! - origin[0]).toBeCloseTo(20, 2);
    expect(polygon.points[0]![1]! - origin[1]).toBeCloseTo(10 + index * 10, 2);
  });
});

test.each(["svg", "json"])("multiple retained arrows still enforce the %s output limit", async format => {
  const pos = `e,150,25 ${curve};e,140,35 ${second}`;
  const complete = await run(pos, format);
  expect(complete.exitCode).toBe(0);
  const limited = await run(pos, format, "", new TextEncoder().encode(complete.stdout).length - 1);
  expect(limited.exitCode).not.toBe(0);
  expect(limited.stderr).toContain("output byte limit");
  expect(limited.stdout).toBe("");
});
