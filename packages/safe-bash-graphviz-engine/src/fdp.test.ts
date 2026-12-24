import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test, vi } from "vitest";
import { renderGraph, layoutCommand, settings } from "./index.js";
import reference from "./fixtures/fdp.json" with { type: "json" };

interface Geometry {
  bb: string;
  objects?: { name: string; pos: string; width: string; height: string }[];
  edges?: { tail: number; head: number; pos: string }[];
}
async function render(source: string, layout = "fdp", options = {}) {
  return JSON.parse(
    new TextDecoder().decode(await renderGraph(source, "json", layout, options, settings({})))
  ) as Geometry;
}
const positions = (graph: Geometry) =>
  (graph.objects ?? []).map((node) => node.pos.split(",").map(Number));
const distance = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);

// Original Graphviz 16.1.3 through @viz-js/viz 3.32.0, recorded once.
// Compare structure and distances, independent of translation/component packing.
test.each(reference.cases)("fdp matches recorded $name geometry", async (expected) => {
  const actual = await render(expected.source);
  expect((actual.objects ?? []).map((n) => [n.name, Number(n.width), Number(n.height)])).toEqual(
    expected.nodes.map((n) => [n.name, Number(n.width), Number(n.height)])
  );
  expect((actual.edges ?? []).map((e) => [e.tail, e.head])).toEqual(
    expected.edges.map((e) => [e.tail, e.head])
  );
  const p = positions(actual),
    q = expected.nodes.map((n) => n.pos.split(",").map(Number));
  for (const edge of expected.edges) {
    const length = distance(q[edge.tail]!, q[edge.head]!);
    // Cooling and grid cutoffs amplify floating-point differences on the path.
    // Its distances remain within 5%; symmetric and positioned controls use 0.1 pt.
    const tolerance =
      expected.name === "chain" || expected.name === "chain-overlap" ? length * 0.05 : 0.1;
    expect(Math.abs(distance(p[edge.tail]!, p[edge.head]!) - length)).toBeLessThan(tolerance);
  }
  if (!expected.nodes.length)
    expect(actual.bb.split(",").map(Number)).toEqual(expected.bb.split(",").map(Number));
  // The shared renderer adds four points of canvas padding on each side.
  if (expected.nodes.length === 1 || expected.name === "positions") {
    const bounds = actual.bb.split(",").map(Number);
    const upstream = expected.bb.split(",").map(Number);
    expect(bounds[2]! - 7.992).toBeCloseTo(upstream[2]!, 2);
    expect(bounds[3]! - 7.992).toBeCloseTo(upstream[3]!, 2);
  }
  for (const edge of actual.edges ?? []) expect(edge.pos).toBeTruthy();
  if (["chain", "disconnected"].includes(expected.name)) {
    for (let i = 0; i < p.length; i++)
      for (let j = 0; j < i; j++)
        expect(Math.abs(p[i]![0]! - p[j]![0]!) >= 72 || Math.abs(p[i]![1]! - p[j]![1]!) >= 36).toBe(
          true
        );
  }
});

test("fdp has its own geometry and honors graph selection over command defaults", async () => {
  const body = "a -- b -- c -- a";
  const expected = positions(await render(`graph { ${body} }`));
  expect(positions(await render(`graph { layout=fdp; ${body} }`, "dot"))).toEqual(expected);
  expect(
    positions(await render(`graph { ${body} }`, "neato", { graph: { layout: "fdp" } }))
  ).toEqual(expected);
  for (const layout of ["dot", "neato"])
    expect(positions(await render(`graph { ${body} }`, layout))).not.toEqual(expected);
});

test("fdp seeds, K, len, and weight control forces", async () => {
  const source = (attrs: string) => `graph { overlap=true; ${attrs}; a -- b }`;
  const length = async (attrs: string) => {
    const p = positions(await render(source(attrs)));
    return distance(p[0]!, p[1]!);
  };
  expect(await length("K=1")).toBeGreaterThan(await length("K=.3"));
  expect(await length("edge [len=2]")).toBeGreaterThan(await length("edge [len=.3]"));
  expect(await length("edge [weight=10]")).toBeLessThan(await length("edge [weight=1]"));
  expect(await render(source("start=7; maxiter=0"))).toEqual(
    await render(source("start=7; maxiter=0"))
  );
  expect(positions(await render(source("start=7; maxiter=0")))).not.toEqual(
    positions(await render(source("start=8; maxiter=0")))
  );
});

test("fdp retains pins and handles coincident starts and self loops", async () => {
  const p = positions(
    await render('graph { a [pos="0,0!"]; b [pos="5,2",pin=true]; c; a--c--b; c--c }')
  );
  expect(p[1]![0]! - p[0]![0]!).toBeCloseTo(360, 2);
  expect(p[1]![1]! - p[0]![1]!).toBeCloseTo(144, 2);
  const same = positions(await render('graph { node [pos="0,0"]; a--b; c }'));
  expect(same.flat().every(Number.isFinite)).toBe(true);
  expect(distance(same[0]!, same[1]!)).toBeGreaterThan(0);
});

test.each([
  "maxiter=-1",
  "maxiter=1.5",
  "maxiter=Infinity",
  "K=NaN",
  "K=-1",
  "T0=Infinity",
  "start=bogus",
  'a [pos="NaN,0"]'
])("fdp rejects invalid controls: %s", async (attributes) => {
  await expect(render(`graph { ${attributes}; a--b }`)).rejects.toThrow();
});

test("fdp admits iteration cost and memory, and checks cancellation inside forces", async () => {
  const reserve = vi.fn();
  await expect(
    renderGraph(
      "graph { maxiter=1000000000; a--b }",
      "json",
      "fdp",
      {},
      settings({}),
      undefined,
      false,
      0,
      -1,
      reserve
    )
  ).rejects.toThrow("layout cost limit");
  expect(reserve).toHaveBeenCalled();
  const reason = new Error("force budget stopped");
  let checks = 0;
  await expect(
    renderGraph(
      "graph { a--b--c--a }",
      "json",
      "fdp",
      {
        checkBudget() {
          if (++checks === 1000) throw reason;
        }
      },
      settings({})
    )
  ).rejects.toBe(reason);
  for (const limits of [
    { maxNodes: 1 },
    { maxEdges: 0 },
    { maxOutputBytes: 5 },
    { maxLayoutCost: 1 }
  ])
    await expect(
      renderGraph("graph { a--b }", "json", "fdp", {}, settings({ limits }))
    ).rejects.toThrow();
});

test.each(["canon", "dot_json", "xdot_json"])(
  "%s skips unused fdp iteration work",
  async (format) => {
    await expect(
      renderGraph("graph { maxiter=1000000000; a--b }", format, "fdp", {}, settings({}))
    ).resolves.toBeInstanceOf(Uint8Array);
  }
);

test.each([
  ["dot", ["-Kfdp"]],
  ["neato", ["-K", "fdp"]],
  ["dot", ["-Glayout=fdp"]]
])("%s selects fdp with %j", async (name, flags) => {
  let stdout = "",
    stderr = "";
  const result = await layoutCommand(name, {}).execute({
    command: name,
    args: createCommandArguments([...flags, "-Tjson"]).args,
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource(reference.cases[2]!.source),
    stdout: {
      async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: {
      async write(bytes) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  });
  expect(result, stderr).toEqual({ exitCode: 0 });
  expect(positions(JSON.parse(stdout))).toEqual(
    positions(await render(reference.cases[2]!.source))
  );
});

test("fdp cancellation during forces leaves the destination and stdout untouched", async () => {
  const { readFuseFile, writeFuseFile } = await import("@poe-code/safe-fs/runtime-core");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/out", new TextEncoder().encode("original"));
  const stdout = { write: vi.fn() }, stderr = { write: vi.fn() };
  const reason = new Error("fdp owner stopped");
  let checks = 0;
  await expect(layoutCommand("dot", {}).execute({
    command: "dot", args: createCommandArguments(["-Kfdp", "-Tsvg", "-o", "/out"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource("graph { a--b--c--a }"), stdout, stderr,
    checkBudget() { if (++checks === 1000) throw reason; }
  })).rejects.toBe(reason);
  expect(stdout.write).not.toHaveBeenCalled();
  expect(stderr.write).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(await readFuseFile(fs, "/out"))).toBe("original");
});
