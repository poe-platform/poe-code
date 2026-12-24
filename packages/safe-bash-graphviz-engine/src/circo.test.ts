import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand, renderGraph, settings } from "./index.js";

const defaults = 'node [shape=box,fixedsize=true,width=1,height=.5,label=""];';
async function render(body: string, layout = "circo", limits = {}) {
  const bytes = await renderGraph(`graph { ${defaults} ${body} }`, "json", layout, {}, settings({ limits }));
  return JSON.parse(new TextDecoder().decode(bytes));
}
const positions = (graph: { objects?: { pos: string }[] }): number[][] =>
  (graph.objects ?? []).map(node => node.pos.split(",").map(Number));
const distance = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);

// Recorded from @viz-js/viz 3.32.0 / original Graphviz 16.1.3, engine=circo.
// Compare pairwise geometry, independent of canvas padding and global rotation.
test.each([
  ["empty", "", []],
  ["single", "a", [[36, 18]]],
  ["pair", "a -- b", [[36, 18], [180, 18]]],
  ["chain", "a -- b; b -- c", [[36, 18], [180, 18], [324, 18]]],
  ["triangle", "a -- b; b -- c; c -- a", [[36, 18], [36, 137.09], [139.13, 77.544]]],
  ["square", "a -- b; b -- c; c -- d; d -- a", [[127.67, 18], [36, 109.67], [127.67, 201.35], [219.35, 109.67]]],
  ["star", "a -- b; a -- c; a -- d", [[108, 142.71], [252, 142.71], [36, 267.42], [36, 18]]],
  ["oneblock chain", "oneblock=true; a -- b; b -- c", [[36, 18], [36, 137.09], [139.13, 77.544]]]
] as const)("circo matches upstream %s geometry", async (_name, body, reference) => {
  const graph = await render(body);
  const actual = positions(graph);
  expect(actual).toHaveLength(reference.length);
  for (let i = 0; i < actual.length; i++)
    for (let j = 0; j < i; j++)
      expect(Math.abs(distance(actual[i]!, actual[j]!) - distance([...reference[i]!], [...reference[j]!]))).toBeLessThan(0.03);
});

test("disconnected components preserve their internal geometry without overlaps", async () => {
  // Upstream: a=(36,18), b=(180,18), c=(216,102), d=(360,102), two edges.
  const graph = await render("a -- b; c -- d; isolated");
  const p = positions(graph);
  expect(p).toHaveLength(5);
  expect(graph.edges.map((edge: { tail: number; head: number }) => [edge.tail, edge.head])).toEqual([[0, 1], [2, 3]]);
  expect(distance(p[0]!, p[1]!)).toBeCloseTo(144, 2);
  expect(distance(p[2]!, p[3]!)).toBeCloseTo(144, 2);
  for (let i = 0; i < p.length; i++)
    for (let j = 0; j < i; j++)
      expect(Math.abs(p[i]![0]! - p[j]![0]!) >= 72 || Math.abs(p[i]![1]! - p[j]![1]!) >= 36).toBe(true);
});

test("mindist controls circle circumference and bridge separation", async () => {
  expect(distance(...positions(await render("mindist=2; a -- b")) as [number[], number[]])).toBeCloseTo(216, 2);
  const a = positions(await render("a -- b; b -- c; c -- a"));
  const b = positions(await render("mindist=2; a -- b; b -- c; c -- a"));
  expect(distance(b[0]!, b[1]!) / distance(a[0]!, a[1]!)).toBeCloseTo(1.5, 3);
});

test("root graph selection reaches circo without changing dot/neato defaults", async () => {
  const body = "a -- b; b -- c; c -- a";
  const circo = positions(await render(body));
  expect(positions(await render(`layout=circo; ${body}`, "dot"))).toEqual(circo);
  expect(positions(await render(body, "dot"))).not.toEqual(circo);
  expect(positions(await render(body, "neato"))).not.toEqual(circo);
});

test("circo respects graph/output limits and owner cancellation", async () => {
  await expect(render("a -- b", "circo", { maxNodes: 1 })).rejects.toThrow("node limit");
  await expect(render("a -- b", "circo", { maxLayoutCost: 1 })).rejects.toThrow("layout cost");
  await expect(render("a -- b", "circo", { maxOutputBytes: 10 })).rejects.toThrow();
  const reason = new Error("owner stopped");
  await expect(renderGraph("graph { a -- b }", "json", "circo", {
    checkBudget() { throw reason; }
  }, settings({}))).rejects.toBe(reason);
  await expect(render("a", "unknown")).rejects.toThrow("unsupported layout: unknown");
});

test.each([["dot", ["-Kcirco", "-Tjson"]], ["neato", ["-K", "circo", "-Tjson"]]])(
  "%s command selects circo", async (name, args) => {
    let stdout = "", stderr = "";
    const result = await layoutCommand(name, {}).execute({
      command: name, args: createCommandArguments(args).args, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: toByteSource(`graph { ${defaults} a -- b; b -- c; c -- a }`),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result, stderr).toEqual({ exitCode: 0 });
    expect(positions(JSON.parse(stdout))).toEqual(positions(await render("a -- b; b -- c; c -- a")));
  }
);

test("the reported directed chain retains its topology and upstream separation", async () => {
  const bytes = await renderGraph(`digraph G { ${defaults} a -> b; b -> c; }`,
    "json", "circo", {}, settings({}));
  const graph = JSON.parse(new TextDecoder().decode(bytes));
  expect(graph.directed).toBe(true);
  expect(graph.edges.map((edge: { tail: number; head: number }) => [edge.tail, edge.head])).toEqual([[0, 1], [1, 2]]);
  const p = positions(graph);
  expect(distance(p[0]!, p[1]!)).toBeCloseTo(144, 2);
  expect(distance(p[0]!, p[2]!)).toBeCloseTo(288, 2);
});

test("loops and parallel edges do not change the circular node placement", async () => {
  const body = "a -- b; b -- c; c -- a";
  const simple = await render(body);
  const multi = await render(`${body}; a -- a; a -- b; b -- a`);
  const a = positions(simple), b = positions(multi);
  expect(multi.edges).toHaveLength(6);
  for (let i = 1; i < a.length; i++)
    expect(distance(a[0]!, a[i]!)).toBeCloseTo(distance(b[0]!, b[i]!), 2);
});

test.each(["-1", "NaN", "Infinity"])("circo rejects invalid mindist=%s", async value => {
  await expect(render(`mindist="${value}"; a -- b`)).rejects.toThrow("invalid circo mindist");
});

test("a branch at a cycle node preserves the cycle ordering", async () => {
  const p = positions(await render("a -- b; b -- c; c -- d; d -- a; b -- leaf"));
  const side = distance(p[0]!, p[1]!);
  for (const [a, b] of [[1, 2], [2, 3], [3, 0]])
    expect(distance(p[a!]!, p[b!]!)).toBeCloseTo(side, 2);
});
