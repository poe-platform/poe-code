import { expect, test } from "vitest";
import { renderGraph, settings } from "./index.js";

async function positions(source: string) {
  const bytes = await renderGraph(source, "json", "neato", {}, settings({}));
  const graph = JSON.parse(new TextDecoder().decode(bytes));
  return Object.fromEntries(
    graph.objects
      .filter((node: { pos?: string }) => node.pos)
      .map((node: { name: string; pos: string }) => [node.name, node.pos.split(",").map(Number)])
  ) as Record<string, [number, number]>;
}
const distance = (points: Record<string, [number, number]>, a = "a", b = "b") =>
  Math.hypot(points[a]![0] - points[b]![0], points[a]![1] - points[b]![1]);

// Graphviz documents pos/len in inches for neato input, and pin/pos! as fixed nodes.
test.each(['pos="0,0!"', 'pos="0,0", pin=true'])("retains pinned placement: %s", async (pin) => {
  const p = await positions(`graph { a [${pin}]; b [pos="10,2!"]; a -- b; }`);
  expect(p.b![0] - p.a![0]).toBeCloseTo(720, 2);
  expect(p.b![1] - p.a![1]).toBeCloseTo(144, 2);
});
test("renderGraph scales input positions without scaling edge lengths", async () => {
  const p = await positions('graph { inputscale=2; a [pos="2,3!"]; b [pos="7,5!"]; a -- b }');
  expect(p.b![0] - p.a![0]).toBeCloseTo(180, 2);
  expect(p.b![1] - p.a![1]).toBeCloseTo(72, 2);
  expect(distance(await positions("graph { inputscale=2; a -- b [len=3] }"))).toBeCloseTo(216, 1);
});
test("len sets the preferred edge length", async () => {
  const short = await positions("graph { a -- b [len=1] }");
  const long = await positions("graph { a -- b [len=10] }");
  expect(distance(short)).toBeCloseTo(72, 1);
  expect(distance(long)).toBeCloseTo(720, 1);
});
test("maxiter=0 preserves supplied starting positions without pinning", async () => {
  const source = 'a [pos="0,0"]; b [pos="4,0"]; a -- b';
  expect(distance(await positions(`graph { maxiter=0; ${source} }`))).toBeCloseTo(288, 2);
  expect(distance(await positions(`graph { ${source} }`))).toBeCloseTo(72, 1);
});
test("numeric start seeds are reproducible and control initial placement", async () => {
  const source = (seed: number) => `graph { maxiter=0; start=${seed}; a -- b -- c -- a }`;
  expect(await positions(source(7))).toEqual(await positions(source(7)));
  expect(await positions(source(7))).not.toEqual(await positions(source(8)));
});
test.each(["major", "KK"])("mode=%s respects edge lengths and pins", async (mode) => {
  const p = await positions(`graph { mode=${mode}; a [pos="0,0!"]; a -- b [len=3] }`);
  expect(distance(p)).toBeCloseTo(216, 1);
});
test.each(["shortpath", "subset", "circuit"])(
  "model=%s produces finite geometry",
  async (model) => {
    const p = await positions(`graph { model=${model}; a -- b -- c -- a }`);
    expect(Object.values(p).flat().every(Number.isFinite)).toBe(true);
  }
);
test("model changes the distance objective", async () => {
  const p = (model: string) => positions(`graph { model=${model}; a -- b -- c -- a }`);
  expect(await p("shortpath")).not.toEqual(await p("circuit"));
  expect(await p("shortpath")).not.toEqual(await p("subset"));
});
test("iteration work is bounded before layout", async () => {
  await expect(positions("graph { maxiter=1000000000; a -- b }")).rejects.toThrow(
    "layout cost limit"
  );
});
test.each(["mode=sgd", "model=unknown", "start=unknown", "maxiter=-1"])(
  "rejects unsupported controls: %s",
  async (control) => {
    await expect(positions(`graph { ${control}; a -- b }`)).rejects.toThrow();
  }
);

test("neato command applies CLI defaults and leaves output intact on control errors", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { readFuseFile, writeFuseFile } = await import("@poe-code/safe-fs/runtime-core");
  const { createCommandArguments, toByteSource } = await import("safe-bash-contracts");
  const { layoutCommand } = await import("./index.js");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/result", new TextEncoder().encode("existing"));
  let stdout = "",
    stderr = "";
  const context = {
    command: "neato",
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdout: {
      async write(bytes: Uint8Array) {
        stdout += new TextDecoder().decode(bytes);
      }
    },
    stderr: {
      async write(bytes: Uint8Array) {
        stderr += new TextDecoder().decode(bytes);
      }
    }
  };
  const result = await layoutCommand("neato", {}).execute({
    ...context,
    args: createCommandArguments(["-Tjson", "-Gmaxiter=0"]).args,
    stdin: toByteSource('graph { a [pos="0,0"]; b [pos="4,0"]; a -- b }')
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  const nodes = JSON.parse(stdout).objects;
  expect(Number(nodes[1].pos.split(",")[0]) - Number(nodes[0].pos.split(",")[0])).toBeCloseTo(
    288,
    2
  );
  stdout = "";
  const error = await layoutCommand("neato", {}).execute({
    ...context,
    args: createCommandArguments(["-Gmaxiter=1000000000", "-o", "/result"]).args,
    stdin: toByteSource("graph { a -- b }")
  });
  expect(error.exitCode).toBe(1);
  expect(stderr).toContain("layout cost limit");
  expect(stdout).toBe("");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/result"))).toBe("existing");
});
test("shortpath and circuit agree on trees, and circuit handles disconnected nodes", async () => {
  const source = (model: string) => `graph { model=${model}; a -- b -- c; d; }`;
  expect(await positions(source("circuit"))).toEqual(await positions(source("shortpath")));
});
test("a free node moves while two pinned nodes retain their relative positions", async () => {
  const p = await positions('graph { a [pos="0,0!"]; b [pos="5,0!"]; c [pos="2,5"]; a -- c -- b }');
  expect(p.b![0] - p.a![0]).toBeCloseTo(360, 2);
  expect(p.b![1] - p.a![1]).toBeCloseTo(0, 2);
  expect(p.c![1] - p.a![1]).toBeLessThan(360);
});

test("circuit distances match three equal resistors in a triangle", async () => {
  // A 3-inch direct path in parallel with the 6-inch indirect path gives 2 inches.
  const p = await positions("graph { model=circuit; edge [len=3]; a -- b -- c -- a }");
  expect(distance(p)).toBeCloseTo(144, 1);
});
test("one iteration distinguishes all-node and single-node relaxation", async () => {
  const source = (mode: string) => `graph { mode=${mode}; maxiter=1; a -- b -- c }`;
  expect(await positions(source("major"))).not.toEqual(await positions(source("KK")));
});
test("coincident starting nodes separate without non-finite output", async () => {
  const p = await positions('graph { node [pos="0,0"]; a -- b }');
  expect(distance(p)).toBeCloseTo(72, 1);
});

test("coincident disconnected input positions produce finite geometry", async () => {
  const p = await positions('graph { node [pos="0,0"]; a; b; }');
  expect(Object.values(p).flat().every(Number.isFinite)).toBe(true);
  expect(distance(p)).toBeGreaterThan(0);
});
