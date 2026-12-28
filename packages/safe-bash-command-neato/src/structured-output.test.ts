import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseDot } from "safe-bash-graphviz-engine";
import { createNeatoCommand } from "./index.js";

const source = 'digraph G { a [shape=ellipse,style=solid]; a -> b [label="link"]; }';

async function run(args: string[], maxOutputBytes?: number, input = source) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
  let stdout = "",
    stderr = "";
  const result = await createNeatoCommand(
    maxOutputBytes === undefined ? {} : { limits: { maxOutputBytes } }
  ).execute({
    command: "neato",
    args: createCommandArguments([...args, "-o", "/output"]).args,
    cwd: "/",
    env: {},
    fs,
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
  return {
    ...result,
    stdout,
    stderr,
    output: new TextDecoder().decode(await readFuseFile(fs, "/output"))
  };
}

// Graphviz's documented JSON contract uses object IDs and drawing operations.
// Portable layout coordinates need not match native Graphviz coordinates.
test("neato's pinned engine writes Graphviz JSON objects and integer edge endpoints", async () => {
  const result = await run(["-Tjson"]);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const graph = JSON.parse(result.output);
  expect(graph).toMatchObject({ name: "G", directed: true, xdotversion: "1.7" });
  expect(graph).not.toHaveProperty("nodes");
  expect(graph).not.toHaveProperty("attributes");
  expect(graph.objects).toMatchObject([
    {
      _gvid: 0,
      name: "a",
      pos: expect.any(String),
      _draw_: expect.arrayContaining([{ op: "e", rect: expect.any(Array) }])
    },
    { _gvid: 1, name: "b" }
  ]);
  expect(graph.edges).toMatchObject([
    {
      _gvid: 0,
      tail: 0,
      head: 1,
      pos: expect.any(String),
      _draw_: expect.any(Array),
      _hdraw_: expect.any(Array)
    }
  ]);
});

test("neato's pinned engine includes DOT edge geometry and retains canonical output", async () => {
  const result = await run(["-Tdot"]);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const edges = parseDot(result.output).statements.filter((statement) => statement.kind === "edge");
  expect(edges).toHaveLength(1);
  expect(edges[0]!.attributes).toMatchObject({ pos: expect.any(String), lp: expect.any(String) });
  expect(edges[0]!.attributes.pos!.startsWith("e,")).toBe(true);
  const canonical = await run(["-Tcanon"]);
  expect(canonical).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(parseDot(canonical.output)).toEqual(parseDot(source));
});

test("neato preserves the destination when structured output exceeds its byte limit", async () => {
  expect(await run(["-Tjson"], 20)).toMatchObject({
    exitCode: 1,
    stdout: "",
    stderr: expect.stringContaining("output byte limit"),
    output: "keep"
  });
});

test("neato's pinned engine accepts positioned input and value-less defaults", async () => {
  const result = await run(
    ["-n2", "-Gcustom", "-Tjson"],
    undefined,
    'graph { a [pos="0,0"]; b [pos="144,72"]; a -- b }'
  );
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const graph = JSON.parse(result.output);
  expect(graph.custom).toBe("true");
  const [a, b] = graph.objects.map((node: { pos: string }) => node.pos.split(",").map(Number));
  expect(b[0] - a[0]).toBeCloseTo(144, 2);
  expect(b[1] - a[1]).toBeCloseTo(72, 2);
});

// Recorded Graphviz 2.43.0 and 16.1.3 positions; no reference executable is needed.
test.each(["-n", "-n2"])("neato's pinned engine preserves the frame for %s -y -Gnotranslate", async (mode) => {
  const input = 'graph { a [pos="0,72"]; b [pos="144,144"]; a -- b }';
  for (const invert of [false, true]) {
    const args = [mode, "-Gnotranslate=true", ...(invert ? ["-y"] : [])];
    const json = await run([...args, "-Tjson"], undefined, input);
    expect(json).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(JSON.parse(json.output).objects.map((node: { pos: string }) => node.pos))
      .toEqual(invert ? ["0,144", "144,72"] : ["0,72", "144,144"]);
    const plain = await run([...args, "-Tplain"], undefined, input);
    expect(plain).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    expect(plain.output.split("\n").filter(line => line.startsWith("node "))
      .map(line => line.split(" ").slice(2, 4)))
      .toEqual(invert ? [["0", "2"], ["2", "1"]] : [["0", "1"], ["2", "2"]]);
  }
});
