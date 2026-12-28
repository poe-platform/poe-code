import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { layoutCommand, type GraphvizCommandsOptions } from "./index.js";

async function run(
  args: string[],
  options: GraphvizCommandsOptions = {},
  source = "digraph { a -> b }"
) {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["a.gv", "b.gv"])
    await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(source));
  let stdout = "",
    stderr = "";
  const result = await layoutCommand("dot", options).execute({
    command: "dot",
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs,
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
    },
    signal: new AbortController().signal
  });
  return { ...result, stdout, stderr, fs };
}
const read = async (result: Awaited<ReturnType<typeof run>>, name: string) =>
  new TextDecoder().decode(await readFuseFile(result.fs, `/${name}`));

test.each(["-Kpatchwork", "-K", "-Glayout=patchwork"])("selects patchwork with %s", async selector => {
  const result = await run([selector, ...(selector === "-K" ? ["patchwork"] : []), "-Tjson"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const graph = JSON.parse(result.stdout);
  expect(graph.bb).toBe("0,0,44.722,44.722");
  expect(graph.objects.map((node: { shape: string }) => node.shape)).toEqual(["box", "box"]);
  expect(graph.edges).toEqual([{ _gvid: 0, tail: 0, head: 1 }]);
});

test("patchwork refuses graph and output limits before replacing a file", async () => {
  for (const limits of [{ maxNodes: 1 }, { maxEdges: 0 }, { maxLayoutCost: 1 }, { maxOutputBytes: 1 }]) {
    const result = await run(["-Kpatchwork", "-Tjson", "-o", "a.gv"], { limits });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("limit exceeded");
    expect(await read(result, "a.gv")).toBe("digraph { a -> b }");
  }
});

// https://graphviz.org/doc/info/command.html: default attributed DOT, nth -T/-o pairing.
test("defaults to attributed DOT and preserves explicit SVG output", async () => {
  const result = await run([]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe((await run(["-Tdot"])).stdout);
  expect(result.stdout).toContain("digraph");
  expect(result.stdout).toContain('"pos"=');
  expect(result.stdout).toContain('"bb"=');
  expect((await run(["-Tsvg"])).stdout).toContain("<svg");
});

test.each([
  ["-Tsvg", "-Tplain", "-o", "a.svg", "-o", "a.txt"],
  ["-o", "a.svg", "-Tsvg", "-o", "a.txt", "-Tplain"]
])("pairs output files and formats by their own occurrence order: %j", async (...args) => {
  const result = await run(args);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe("");
  expect(await read(result, "a.svg")).toContain("<svg");
  expect(await read(result, "a.txt")).toContain("graph 1 ");
});

test("writes unmatched formats to stdout and repeats the last format for extra files", async () => {
  const result = await run(["-Tsvg", "-Tplain", "-o", "a.svg"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(await read(result, "a.svg")).toContain("<svg");
  expect(result.stdout).toBe((await run(["-Tplain"])).stdout);
  const copies = await run(["-Tplain", "-o", "one", "-o", "two"]);
  expect(copies.exitCode, copies.stderr).toBe(0);
  expect(await read(copies, "one")).toBe(await read(copies, "two"));
});

test("concatenates multiple inputs for each explicit output", async () => {
  const result = await run(["-Tplain", "-o", "out", "a.gv", "b.gv"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(await read(result, "out")).toBe((await run(["-Tplain"])).stdout.repeat(2));
});

test("automatically names every input and format, including stdin", async () => {
  const result = await run(["-O", "-Tsvg", "-Tplain", "a.gv", "b.gv"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe("");
  for (const name of ["a.gv", "b.gv"]) {
    expect(await read(result, `${name}.svg`)).toContain("<svg");
    expect(await read(result, `${name}.plain`)).toContain("graph 1 ");
  }
  const stdin = await run(["-O"]);
  expect(stdin.exitCode, stdin.stderr).toBe(0);
  expect(await read(stdin, "noname.gv.dot")).toContain("digraph");
});

test("accepts available renderer/formatter selectors and reports unavailable ones", async () => {
  const result = await run(["-Tsvg:svg:core", "-v"]);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe((await run(["-Tsvg"])).stdout);
  expect(result.stderr).toContain("svg:svg:core");
  for (const selector of ["svg:", "svg:cairo", "svg:svg:missing"]) {
    const invalid = await run([`-T${selector}`, "-o", "out"]);
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stdout).toBe("");
    expect(invalid.stderr).toContain("svg:svg:core");
    await expect(read(invalid, "out")).rejects.toThrow();
  }
});

test("quiet flags keep errors and exit status except at level two", async () => {
  expect((await run(["-q"])).stdout).toBe((await run([])).stdout);
  const error = await run(["-q"], {}, "invalid");
  expect(error.exitCode).toBe(1);
  expect(error.stderr).not.toBe("");
  const silent = await run(["-q2"], {}, "invalid");
  expect(silent.exitCode).toBe(1);
  expect(silent.stderr).toBe("");
});

test("inverts plain coordinates without changing SVG", async () => {
  const normal = await run(["-Tplain"]),
    inverted = await run(["-y", "-Tplain"]);
  expect(inverted.exitCode, inverted.stderr).toBe(0);
  const lines = normal.stdout
    .trim()
    .split("\n")
    .map((line) => line.split(" "));
  const flipped = inverted.stdout
    .trim()
    .split("\n")
    .map((line) => line.split(" "));
  const height = Number(lines[0]![3]);
  for (let i = 1; i < 3; i++) {
    expect(flipped[i]![2]).toBe(lines[i]![2]);
    expect(Number(flipped[i]![3])).toBeCloseTo(height - Number(lines[i]![3]), 4);
  }
  expect((await run(["-y", "-Tsvg"])).stdout).toBe((await run(["-Tsvg"])).stdout);
});

test("bounds aggregate output before publishing any output file", async () => {
  const single = await run(["-Tplain"]);
  const result = await run(["-Tplain", "-Tplain", "-o", "one", "-o", "two"], {
    limits: { maxOutputBytes: new TextEncoder().encode(single.stdout).length }
  });
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("output byte limit");
  expect(result.stdout).toBe("");
  await expect(read(result, "one")).rejects.toThrow();
  await expect(read(result, "two")).rejects.toThrow();
});

test("keeps stdout in graph order across multiple formats", async () => {
  const input = "digraph A { a -> b } digraph B { c -> d }";
  const combined = await run(["-Tplain", "-Tcanon"], {}, input);
  const firstPlain = await run(["-Tplain"], {}, "digraph A { a -> b }");
  const firstCanon = await run(["-Tcanon"], {}, "digraph A { a -> b }");
  const secondPlain = await run(["-Tplain"], {}, "digraph B { c -> d }");
  const secondCanon = await run(["-Tcanon"], {}, "digraph B { c -> d }");
  expect(combined.exitCode, combined.stderr).toBe(0);
  expect(combined.stdout).toBe(
    firstPlain.stdout + firstCanon.stdout + secondPlain.stdout + secondCanon.stdout
  );
});

test("automatic names retain graphs and reverse renderer suffixes", async () => {
  const result = await run(["-O", "-Tsvg:svg:core", "a.gv"], {}, "digraph A { a } digraph B { b }");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(await read(result, "a.gv.core.svg.svg")).toContain("<title>A</title>");
  expect(await read(result, "a.gv.2.core.svg.svg")).toContain("<title>B</title>");
});

test("inverts DOT and JSON node, edge, label and drawing coordinates", async () => {
  const input = 'digraph { subgraph cluster_a { a; b; a -> b [label="edge"]; } }';
  const normal = JSON.parse((await run(["-Tjson"], {}, input)).stdout);
  const invertedResult = await run(["-y", "-Tjson"], {}, input);
  expect(invertedResult.exitCode, invertedResult.stderr).toBe(0);
  const inverted = JSON.parse(invertedResult.stdout);
  const height = Number(normal.bb.split(",")[3]);
  for (let i = 1; i < normal.objects.length; i++) {
    const before = normal.objects[i],
      after = inverted.objects[i];
    expect(after.width).toBe(before.width);
    expect(after.pos.split(",")[0]).toBe(before.pos.split(",")[0]);
    expect(Number(after.pos.split(",")[1])).toBeCloseTo(
      height - Number(before.pos.split(",")[1]),
      3
    );
  }
  expect(Number(inverted.edges[0].lp.split(",")[1])).toBeCloseTo(
    height - Number(normal.edges[0].lp.split(",")[1]),
    3
  );
  const beforeCurve = normal.edges[0]._draw_.find(
    (operation: { op: string }) => operation.op === "b"
  ).points;
  const afterCurve = inverted.edges[0]._draw_.find(
    (operation: { op: string }) => operation.op === "b"
  ).points;
  for (let i = 0; i < beforeCurve.length; i++) {
    expect(afterCurve[i][0]).toBe(beforeCurve[i][0]);
    expect(afterCurve[i][1]).toBeCloseTo(height - beforeCurve[i][1], 3);
  }
  const dot = await run(["-y"], {}, input);
  expect(dot.exitCode, dot.stderr).toBe(0);
  expect(dot.stdout).toContain(`"pos"="${inverted.objects[1].pos}"`);
  expect(dot.stdout).toContain(`"pos"="${inverted.edges[0].pos}"`);
});

// https://graphviz.org/docs/outputs/plain/: plain-ext preserves edge port names.
test.each(["a:out:e -> b:in:w", 'a -> b [tailport="out:e",headport="in:w"]'])(
  "plain-ext retains ports while plain keeps bare node names: %s",
  async (edge) => {
    const source = `digraph { a [shape=record,label="<out> Out"]; b [shape=record,label="<in> In"]; ${edge} }`;
    const result = await run(["-Tplain-ext:dot:core", "-o", "ports.txt"], {}, source);
    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(await read(result, "ports.txt")).toContain('edge "a:out:e" "b:in:w" ');
    const plain = await run(["-Tplain"], {}, source);
    expect(plain.exitCode, plain.stderr).toBe(0);
    expect(plain.stdout).toContain('edge "a" "b" ');
  }
);

// https://graphviz.org/docs/outputs/xdot/: drawing strings are length-prefixed UTF-8.
test("xdot emits geometry and drawing instructions, including Unicode labels", async () => {
  const result = await run(["-Txdot"], {}, 'digraph G { a [label="café"]; a -> b }');
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain('"xdotversion"="1.7"');
  expect(result.stdout).toContain('"_draw_"=');
  expect(result.stdout).toContain('"_ldraw_"=');
  expect(result.stdout).toContain("5 -café");
  expect(result.stdout).toContain('"pos"=');
});

test.each(["plain-ext", "xdot", "gv"])(
  "%s respects graph and output budgets before writing",
  async (format) => {
    for (const limits of [{ maxNodes: 0 }, { maxOutputBytes: 1 }]) {
      const result = await run([`-T${format}`, "-o", "out"], { limits });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("limit exceeded");
      await expect(read(result, "out")).rejects.toThrow();
    }
  }
);

test("gv accepts its DOT device and retains the requested automatic filename", async () => {
  const result = await run(["-Tgv:dot:core", "-O", "a.gv"]);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await read(result, "a.gv.core.dot.gv")).toBe((await run(["-Tdot"])).stdout);
  const choices = await run(["-Tgv:"]);
  expect(choices).toMatchObject({ exitCode: 1, stdout: "" });
  expect(choices.stderr).toContain("gv:dot:core");
});

test.each(["-Tunknown", "-Kunknown"])(
  "rejects selectors outside the portable profile without side effects: %s",
  async (selector) => {
    const result = await run([selector, "-o", "out"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toBe("");
    await expect(read(result, "out")).rejects.toThrow();
  }
);

test("dot honors graph layout over -K and CLI attributes over initial graph layout", async () => {
  const graph = "graph { layout=neato; a -- b; b -- c; c -- a }";
  expect((await run(["-Tjson", "-Kdot"], {}, graph)).stdout)
    .toBe((await run(["-Tjson", "-Kneato"], {}, graph)).stdout);
  const result = await run(["-Tjson", "-Kdot", "-Glayout=dot"], {}, graph);
  const expected = await run(["-Tjson", "-Kdot"], {}, graph.replace("layout=neato", "layout=dot"));
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toBe(expected.stdout);
});

test("graph-selected neato rejects excess work without replacing output", async () => {
  const result = await run(["-Tjson", "-o", "a.gv"], {},
    "graph { layout=neato; maxiter=1000000000; a -- b }");
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("layout cost limit exceeded");
  expect(result.stdout).toBe("");
  expect(await read(result, "a.gv")).toBe(
    "graph { layout=neato; maxiter=1000000000; a -- b }");
});

test.each(["png", "jpeg", "webp"])("%s reports rounded pixel-budget refusals as usage errors", async format => {
  const source = 'digraph { size="0.5,0.5!"; dpi=72; a -> b }';
  expect(await run([`-T${format}`, "-o", "out"], { limits: { maxPixels: 576 } }, source))
    .toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(await run([`-T${format}`, "-o", "out"], { limits: { maxPixels: 575 } }, source))
    .toMatchObject({ exitCode: 1, stdout: "", stderr: "dot: raster pixel limit exceeded\n" });
});


test.each([["-Kosage"], ["-K", "osage"], ["-Glayout=osage"]])(
  "selects osage from command arguments: %j", async (...args) => {
    const source = 'digraph { node[shape=box,fixedsize=true,width=1,height=.5,label=""];a->b;b->c }';
    const result = await run([...args, "-Tjson"], {}, source);
    expect(result.exitCode, result.stderr).toBe(0);
    const graph = JSON.parse(result.stdout);
    expect(graph.bb).toBe("0,0,148,76");
    expect(graph.objects.map((node: { pos: string }) => node.pos)).toEqual(["36,58", "112,58", "36,18"]);
  }
);

test("selects the Tcl/Tk canvas device through the CLI", async () => {
  const basic = await run(["-Ttk"]);
  expect(basic.exitCode, basic.stderr).toBe(0);
  expect(basic.stdout).toContain("$c create oval ");
  expect(basic.stdout).toContain("-smooth bezier");
  expect(basic.stdout).not.toContain("<svg");
  expect((await run(["-Ttk:tk:core"])).stdout).toBe(basic.stdout);
  expect((await run(["-Ttk:"])).stderr).toContain("tk:tk:core");
  expect((await run(["-Ttk:svg:core"])).exitCode).toBe(1);
  expect((await run(["--help"])).stdout).toContain("tk");
});
