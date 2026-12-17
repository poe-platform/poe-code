import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { layoutCommand, type GraphvizCommandsOptions } from "./index.js";

async function run(source: string, args: string[], options: GraphvizCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.dot", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
  let stdout = "",
    stderr = "";
  const result = await layoutCommand("dot", options).execute({
    command: "dot",
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs,
    stdin: toByteSource(source),
    signal: new AbortController().signal,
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

// Graphviz processes consecutive top-level graph definitions independently, in input order.
const first =
  'strict digraph first { node [color=red]; subgraph cluster_a { a [label="} graph {", tooltip=<<B>{}</B>>]; } a -> b; }';
const second = "graph second { a -- b; }";
const stream = first + "\n/* } graph fake {} */\n" + second;

test.each(["canon", "svg", "plain"])(
  "renders a graph stream as consecutive %s outputs",
  async (format) => {
    const one = await run(first, ["-T" + format]);
    const two = await run(second, ["-T" + format]);
    expect([one.exitCode, two.exitCode]).toEqual([0, 0]);
    for (const input of [[], ["input.dot"], ["-"]]) {
      const result = await run(stream, ["-T" + format, ...input]);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(one.stdout + two.stdout);
    }
    const file = await run(stream, ["-T" + format, "-o", "output", "input.dot"]);
    expect(file.exitCode, file.stderr).toBe(0);
    expect(file.stdout).toBe("");
    expect(file.output).toBe(one.stdout + two.stdout);
  }
);

test("retains graph ordering across multiple input files", async () => {
  const one = await run(stream, ["-Tcanon"]);
  const two = await run(stream, ["-Tcanon", "input.dot", "input.dot"]);
  expect(two.exitCode, two.stderr).toBe(0);
  expect(two.stdout).toBe(one.stdout.repeat(2));
});

test("bounds cumulative stream output and rejects later invalid or oversized graphs before writing", async () => {
  const source = "digraph { a }";
  const single = await run(source, ["-Tcanon"]);
  for (const [input, limits, diagnostic] of [
    [
      source.repeat(2),
      { maxOutputBytes: new TextEncoder().encode(single.stdout).length },
      "output byte limit"
    ],
    [source + "digraph { a -> b }", { maxNodes: 1 }, "node limit"],
    [source + "graph { a -> b }", {}, "Wrong edge operator"],
    [source + "garbage", {}, "Expected graph"]
  ] as const) {
    const result = await run(input, ["-Tcanon", "-o", "output"], { limits });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(diagnostic);
    expect(result.stdout).toBe("");
    expect(result.output).toBe("keep");
  }
});

test("empty and comment-only streams produce no graph output", async () => {
  for (const source of ["", " // empty\n /* no graph */"]) {
    const result = await run(source, ["-Tcanon"]);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  }
});

test("checks original UTF-8 command input without charging serialized AST bytes", async () => {
  const source = "digraph{é->b}";
  const size = new TextEncoder().encode(source).length;
  for (const maxInputBytes of [0, size - 1]) {
    await expect(
      run(source, ["-Tcanon", "-o", "output"], { limits: { maxInputBytes } })
    ).rejects.toThrow("input byte limit exceeded");
  }
  const result = await run(source, ["-Tcanon", "-o", "output"], {
    limits: { maxInputBytes: size }
  });
  expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(result.output).toBe((await run(source, ["-Tcanon"])).stdout);
});
