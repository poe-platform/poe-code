import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { layoutCommand } from "./index.js";

async function run(
  args: string[],
  source = 'graph { a [pos="0,0"]; b [pos="144,72"]; a -- b }',
  maxOutputBytes?: number
) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/result", new TextEncoder().encode("keep"));
  let stdout = "",
    stderr = "";
  const result = await layoutCommand(
    "neato",
    maxOutputBytes ? { limits: { maxOutputBytes } } : {}
  ).execute({
    command: "neato",
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(source),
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
  return { ...result, stdout, stderr, fs };
}
const positions = (text: string): number[][] =>
  JSON.parse(text).objects.map((node: { pos: string }) => node.pos.split(",").map(Number));

// Recorded with Graphviz 16.1.3: pinned delta (360,144), released (66.85,26.74).
test.each([
  ["true", 360, 144],
  ["1", 360, 144],
  ["yes", 360, 144],
  ["TRUE", 360, 144],
  ["True", 360, 144],
  ["YES", 360, 144],
  ["YeS", 360, 144],
  ["false", 66.85, 26.74],
  ["FALSE", 66.85, 26.74],
  ["no", 66.85, 26.74],
  ["0", 66.85, 26.74]
] as const)("pin=%s uses Graphviz boolean semantics", async (pin, dx, dy) => {
  const result = await run(
    ["-Tjson"],
    `graph { a [pos="2,3", pin=${pin}]; b [pos="7,5", pin=${pin}]; a -- b; }`
  );
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const [a, b] = positions(result.stdout);
  expect(b![0]! - a![0]!).toBeCloseTo(dx, 2);
  expect(b![1]! - a![1]!).toBeCloseTo(dy, 2);
});

// https://graphviz.org/doc/info/command.html: -n uses points; -s defaults to 72.
test.each(["-n", "-n1", "-n2"])(
  "%s retains node separation in points without solving",
  async (mode) => {
    const result = await run([mode, "-Tjson"]);
    expect(result.exitCode, result.stderr).toBe(0);
    const [a, b] = positions(result.stdout);
    expect(b![0]! - a![0]!).toBeCloseTo(144, 2);
    expect(b![1]! - a![1]!).toBeCloseTo(72, 2);
  }
);
test.each([
  ["-s", 144],
  ["-s72", 144],
  ["-s144", 72]
] as const)("%s scales input positions before layout", async (flag, dx) => {
  const result = await run([flag, "-Gmaxiter=0", "-Tjson"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const [a, b] = positions(result.stdout);
  expect(b![0]! - a![0]!).toBeCloseTo(dx, 2);
  expect(b![1]! - a![1]!).toBeCloseTo(dx / 2, 2);
});
// Recorded Graphviz 16.1.3 coordinates for (2,3) and (7,5), in points.
test.each([
  ["", 360, 144],
  ["inputscale=1;", 360, 144],
  ["inputscale=2;", 180, 72],
  ["inputscale=0;", 5, 2],
  ["inputscale=72;", 5, 2]
] as const)("graph %s scales pinned input positions", async (attribute, dx, dy) => {
  const result = await run(
    ["-Tjson"],
    `graph { ${attribute} a [pos="2,3!"]; b [pos="7,5!"]; a -- b; }`
  );
  expect(result.exitCode, result.stderr).toBe(0);
  const [a, b] = positions(result.stdout);
  expect(b![0]! - a![0]!).toBeCloseTo(dx, 2);
  expect(b![1]! - a![1]!).toBeCloseTo(dy, 2);
  expect(JSON.parse(result.stdout).objects[0].width).toBe("0.75");
});
test.each(["node [pin=true];", "maxiter=0;"])(
  "inputscale applies with %s",
  async (control) => {
    const result = await run(
      ["-Tjson"],
      `graph { inputscale=2; ${control} a [pos="2,3"]; b [pos="7,5"]; a -- b; }`
    );
    expect(result.exitCode, result.stderr).toBe(0);
    const [a, b] = positions(result.stdout);
    expect(b![0]! - a![0]!).toBeCloseTo(180, 2);
    expect(b![1]! - a![1]!).toBeCloseTo(72, 2);
  }
);
test.each([
  ["-s", 5],
  ["-s1", 360],
  ["-s144", 2.5]
] as const)("%s takes precedence over graph inputscale", async (flag, dx) => {
  const result = await run(
    [flag, "-Tjson"],
    'graph { inputscale=2; a [pos="2,3!"]; b [pos="7,5!"]; a -- b; }'
  );
  expect(result.exitCode, result.stderr).toBe(0);
  const [a, b] = positions(result.stdout);
  expect(b![0]! - a![0]!).toBeCloseTo(dx, 2);
});
test("no-layout mode ignores graph inputscale", async () => {
  const result = await run(
    ["-n2", "-Tjson"],
    'graph { inputscale=2; a [pos="2,3"]; b [pos="7,5"]; a -- b; }'
  );
  expect(result.exitCode, result.stderr).toBe(0);
  const [a, b] = positions(result.stdout);
  expect(b![0]! - a![0]!).toBeCloseTo(5, 2);
  expect(b![1]! - a![1]!).toBeCloseTo(2, 2);
});
test("no-layout mode ignores input scale and solver-only controls", async () => {
  const result = await run(["-n2", "-s144", "-Gmaxiter=1000000000", "-Tjson"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const [a, b] = positions(result.stdout);
  expect(b![0]! - a![0]!).toBeCloseTo(144, 2);
});
test("-n2 retains supplied spline geometry and -n recomputes it", async () => {
  const source =
    'graph { a [pos="0,0"]; b [pos="144,72"]; a -- b [pos="0,0 48,100 96,100 144,72"]; }';
  const retained = await run(["-n2", "-Tjson"], source);
  expect(retained.exitCode, retained.stderr).toBe(0);
  const graph = JSON.parse(retained.stdout);
  const curve = graph.edges[0].pos.split(" ").map((pair: string) => pair.split(",").map(Number));
  const [a] = positions(retained.stdout);
  expect(
    curve.map((p: number[]) => [Math.round(p[0]! - a![0]!), Math.round(p[1]! - a![1]!)])
  ).toEqual([
    [0, 0],
    [48, 100],
    [96, 100],
    [144, 72]
  ]);
  const rerouted = await run(["-n", "-Tjson"], source);
  expect(rerouted.exitCode, rerouted.stderr).toBe(0);
  expect(JSON.parse(rerouted.stdout).edges[0].pos).not.toBe(graph.edges[0].pos);
});
test("value-less attributes mean true without consuming the following option", async () => {
  const result = await run(["-Gcustom", "-Npin", "-Ecustom", "-Tjson"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const graph = JSON.parse(result.stdout);
  expect(graph.custom).toBe("true");
  expect(graph.objects[0].pin).toBe("true");
  expect(graph.edges[0].custom).toBe("true");
});
test.each(["-n0", "-n3", "-s0", "-sNaN", "-s-1", "-n2"])(
  "%s rejects invalid input before overwriting output",
  async (flag) => {
    const result = await run([flag, "-o/result"], "graph { a -- b }");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).not.toBe("");
    expect(result.stdout).toBe("");
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toBe("keep");
  }
);
test("default attributed DOT and explicit SVG remain available", async () => {
  const dot = await run([], "graph { a -- b }");
  expect(dot.exitCode, dot.stderr).toBe(0);
  expect(dot.stdout).toContain('"pos"=');
  const svg = await run(["-Tsvg:svg:core"], "graph { a -- b }");
  expect(svg.exitCode, svg.stderr).toBe(0);
  expect(svg.stdout).toContain("<svg");
});
test("multiple outputs, automatic naming, diagnostics and inversion compose with -n2", async () => {
  const result = await run(["-n2", "-y", "-v", "-O", "-Tjson", "-Tdot"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("layout neato");
  const json = new TextDecoder().decode(await readFuseFile(result.fs, "/noname.gv.json"));
  const [a, b] = positions(json);
  expect(b![1]! - a![1]!).toBeCloseTo(-72, 2);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/noname.gv.dot"))).toContain(
    '"pos"='
  );
});
test("positioned output still respects the cumulative byte limit", async () => {
  const result = await run(["-n2", "-Tdot", "-o/result"], undefined, 20);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("output byte limit");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toBe("keep");
});

test("-n2 keeps arrow markers, cubic segments and label positions", async () => {
  const source =
    'digraph { a [pos="0,0"]; b [pos="144,72"]; a -> b [label="edge", lp="60,120", pos="e,140,70 s,4,2 0,0 24,100 48,100 72,50 96,100 120,100 144,72"]; }';
  const result = await run(["-n2", "-Tjson"], source);
  expect(result.exitCode, result.stderr).toBe(0);
  const graph = JSON.parse(result.stdout);
  const a = positions(result.stdout)[0]!;
  const edge = graph.edges[0];
  const marker = edge.pos.split(" ")[0].split(",");
  expect(marker[0]).toBe("e");
  expect(Number(marker[1]) - a[0]!).toBeCloseTo(140, 2);
  expect(Number(marker[2]) - a[1]!).toBeCloseTo(70, 2);
  expect(Number(edge.lp.split(",")[1]) - a[1]!).toBeCloseTo(120, 2);
  expect(edge._draw_.find((op: { op: string }) => op.op === "b").points).toHaveLength(7);
});
test.each(['pos="0,0 1,2"', 'pos="NaN,0 1,2 3,4 5,6"'])(
  "invalid retained %s leaves output intact",
  async (attribute) => {
    const result = await run(
      ["-n2", "-o/result"],
      `graph { a [pos="0,0"]; a -- a [${attribute}]; }`
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("invalid neato edge");
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toBe("keep");
  }
);
test("repeated formats and explicit filenames pair in order", async () => {
  const result = await run(["-Tdot", "-o/result", "-Tsvg", "-o/image"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe("");
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toContain('"pos"=');
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/image"))).toContain("<svg");
});
test("portable layout and renderer boundaries remain explicit, including quiet errors", async () => {
  for (const flag of ["-Kunknown", "-Tsvg:cairo"]) {
    const result = await run([flag, "-o/result"]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).not.toBe("");
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result"))).toBe("keep");
  }
  const quiet = await run(["-q2", "-n2"], "graph { a }");
  expect(quiet.exitCode).toBe(1);
  expect(quiet.stderr).toBe("");
  expect((await run(["-Kdot", "-Tplain"], "graph { a -- b }")).exitCode).toBe(0);
});

test("-n1 can separate coincident nodes while -n2 preserves them", async () => {
  const source = 'graph { overlap=false; node [pos="0,0"]; a -- b }';
  const kept = await run(["-n2", "-Tjson"], source);
  expect(kept.exitCode, kept.stderr).toBe(0);
  expect(positions(kept.stdout)[0]).toEqual(positions(kept.stdout)[1]);
  const separated = await run(["-n1", "-Tjson"], source);
  expect(separated.exitCode, separated.stderr).toBe(0);
  const [a, b] = positions(separated.stdout);
  expect(Math.abs(b![0]! - a![0]!)).toBeGreaterThan(54);
});
