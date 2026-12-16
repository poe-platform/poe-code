import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { parseDot } from "safe-bash-graphviz-engine";
import { createNeatoCommand } from "./index.js";

const source = 'digraph G { a [shape=ellipse,style=solid]; a -> b [label="link"]; }';

async function run(format: string, maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
  let stdout = "",
    stderr = "";
  const result = await createNeatoCommand(
    maxOutputBytes === undefined ? {} : { limits: { maxOutputBytes } }
  ).execute({
    command: "neato",
    args: createCommandArguments([`-T${format}`, "-o", "/output"]).args,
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
  const result = await run("json");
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
  const result = await run("dot");
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const edges = parseDot(result.output).statements.filter((statement) => statement.kind === "edge");
  expect(edges).toHaveLength(1);
  expect(edges[0]!.attributes).toMatchObject({ pos: expect.any(String), lp: expect.any(String) });
  expect(edges[0]!.attributes.pos!.startsWith("e,")).toBe(true);
  const canonical = await run("canon");
  expect(canonical).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  expect(parseDot(canonical.output)).toEqual(parseDot(source));
});

test("neato preserves the destination when structured output exceeds its byte limit", async () => {
  expect(await run("json", 20)).toMatchObject({
    exitCode: 1,
    stdout: "",
    stderr: expect.stringContaining("output byte limit"),
    output: "keep"
  });
});
