import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { layoutCommand } from "./index.js";

const source =
  'digraph { a [shape=hexagon,URL="/node",label=<<TABLE CELLBORDER="1"><TR><TD><B>Bold</B></TD><TD HREF="/cell">Cell</TD></TR></TABLE>>]; a -> b [arrowhead=diamond,arrowtail=odot,dir=both,href="/edge"] }';
async function run(format: string, input = source, maxOutputBytes = 100_000) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "",
    stderr = "";
  const result = await layoutCommand("dot", { limits: { maxOutputBytes } }).execute({
    command: "dot",
    args: createCommandArguments([`-T${format}`, "-o", "graph"]).args,
    fs,
    cwd: "/",
    env: {},
    signal: new AbortController().signal,
    stdin: toByteSource(input),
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

test("dot keeps shapes, HTML and hyperlinks in virtual SVG output", async () => {
  const result = await run("svg");
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
  const svg = new TextDecoder().decode(await readFuseFile(result.fs, "/graph"));
  expect(svg).toContain('font-weight="bold"');
  expect(svg).toContain('href="/cell"');
  expect(svg).toContain('href="/node"');
  expect(svg).toContain('href="/edge"');
  expect(svg).toContain('class="arrowhead"');
  expect(svg).toContain('class="arrowtail"');
});

test("JSON drawings retain linked shapes, HTML text and non-polygon arrowheads", async () => {
  const result = await run("json");
  expect(result.exitCode, result.stderr).toBe(0);
  const graph = JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/graph")));
  expect(graph.objects[0]._draw_).toContainEqual(
    expect.objectContaining({ op: "p", points: expect.any(Array) })
  );
  expect(graph.objects[0]._draw_.find((op: { op: string }) => op.op === "p").points).toHaveLength(
    6
  );
  expect(graph.objects[0]._ldraw_).toContainEqual(
    expect.objectContaining({ op: "T", text: "Bold" })
  );
  expect(graph.objects[0]._ldraw_).toContainEqual({ op: "t", fontchar: 1 });
  expect(graph.edges[0]._hdraw_).toContainEqual(
    expect.objectContaining({ op: "P", points: expect.any(Array) })
  );
  expect(graph.edges[0]._hdraw_.find((op: { op: string }) => op.op === "P").points).toHaveLength(4);
  expect(graph.edges[0]._tdraw_).toContainEqual(expect.objectContaining({ op: "e" }));
  const plain = await run("json", "digraph { a -> b [arrowhead=none] }");
  expect(plain.exitCode).toBe(0);
  expect(
    JSON.parse(new TextDecoder().decode(await readFuseFile(plain.fs, "/graph"))).edges[0]._hdraw_
  ).toBeUndefined();
});

test("HTML output still obeys output limits and rejects external image tags", async () => {
  const limited = await run("svg", source, 32);
  expect(limited.exitCode).toBe(1);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("output byte limit");
  await expect(readFuseFile(limited.fs, "/graph")).rejects.toThrow();
  const external = await run(
    "svg",
    'graph { a [label=<<IMG SRC="https://example.com/image.png"/>>] }'
  );
  expect(external.exitCode).toBe(1);
  expect(external.stderr).toContain("Unsupported DOT HTML tag");
  await expect(readFuseFile(external.fs, "/graph")).rejects.toThrow();
});

test("dot preserves left, right and centered label lines in the output file", async () => {
  const result = await run("svg", String.raw`digraph { a -> b [label="Left\lRight\rCenter\n"] }`);
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
  const svg = new TextDecoder().decode(await readFuseFile(result.fs, "/graph"));
  const lines = [
    ...svg.matchAll(/<text[^>]*text-anchor="([^"]+)"[^>]*>(Left|Right|Center)<\/text>/g)
  ];
  expect(lines.map((line) => [line[2], line[1]])).toEqual([
    ["Left", "start"],
    ["Right", "end"],
    ["Center", "middle"]
  ]);
});
