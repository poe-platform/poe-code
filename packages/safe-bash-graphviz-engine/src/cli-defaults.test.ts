import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { layoutCommand, renderGraph, settings } from "./index.js";

async function run(name: string, source: string, flags: string[]) {
  let stdout = "", stderr = "";
  const result = await layoutCommand(name, {}).execute({
    command: name,
    args: createCommandArguments(["-Tdot_json", ...flags]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  return JSON.parse(stdout);
}

// Recorded Graphviz 2.43.0 CLI projections; no native executable is needed.
// https://graphviz.org/doc/info/command.html: flags override initial declarations.
for (const name of ["dot", "neato"]) {
  test.each([
    ["node[color=red];a;b[color=green]", "-Ncolor=blue", { objects: [{ color: "blue" }, { color: "green" }] }],
    ["edge[color=red];a--b;b--c[color=green]", "-Ecolor=blue", { edges: [{ color: "blue" }, { color: "green" }] }],
    ["graph[bgcolor=red];a", "-Gbgcolor=blue", { bgcolor: "blue" }],
    ["bgcolor=red;a", "-Gbgcolor=blue", { bgcolor: "blue" }]
  ] as const)(`${name} overrides initial defaults: %s`, async (body, flag, expected) => {
    expect(await run(name, `graph G { ${body} }`, [flag])).toMatchObject(expected);
  });

  test(`${name} preserves explicit attributes and supplies missing defaults`, async () => {
    expect(await run(name, "graph { a;b[color=green];a--b[color=green];b--c }", ["-Ncolor=blue", "-Ecolor=blue"]))
      .toMatchObject({ objects: [{ color: "blue" }, { color: "green" }, { color: "blue" }], edges: [{ color: "green" }, { color: "blue" }] });
  });

  test(`${name} preserves ordered source defaults without flags`, async () => {
    expect(await run(name, "graph { node[color=red];a;node[color=green];b }", []))
      .toMatchObject({ objects: [{ color: "red" }, { color: "green" }] });
  });

  test(`${name} stops initial declarations at a subgraph and keeps scoped overrides`, async () => {
    expect(await run(name, "graph { node[color=red]; {a;node[color=green];b} node[color=yellow];c }", ["-Ncolor=blue"]))
      .toMatchObject({ objects: [{ nodes: [1, 2] }, { color: "blue" }, { color: "green" }, { color: "yellow" }] });
  });

  test(`${name} applies flags after all initial declarations, including empty graphs`, async () => {
    expect(await run(name, "graph { bgcolor=red;graph[bgcolor=green] }", ["-Gbgcolor=blue"]))
      .toMatchObject({ bgcolor: "blue" });
    expect(await run(name, "graph { node[color=red];node[color=green];a }", ["-Ncolor=blue"]))
      .toMatchObject({ objects: [{ color: "blue" }] });
  });
}

test("direct rendering keeps source defaults above caller fallbacks", async () => {
  const bytes = await renderGraph(
    "graph { bgcolor=red;node[color=red];edge[color=red];a;b[color=green];a--b;b--c[color=green] }",
    "dot_json", "neato",
    { graph: { bgcolor: "blue" }, node: { color: "blue" }, edge: { color: "blue" } },
    settings({})
  );
  expect(JSON.parse(new TextDecoder().decode(bytes))).toMatchObject({
    bgcolor: "red", objects: [{ color: "red" }, { color: "green" }, { color: "red" }],
    edges: [{ color: "red" }, { color: "green" }]
  });
});
