import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createNeatoCommand } from "../../src/commands/neato/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

async function run(source: string, args: string[], maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/graphs.dot", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/output", new TextEncoder().encode("keep"));
  let stdout = "", stderr = "";
  const result = await createNeatoCommand(
    maxOutputBytes === undefined ? {} : { limits: { maxOutputBytes } }
  ).execute({
    command: "neato",
    args: createCommandArguments(args).args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: toByteSource(source),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/graphs.dot")), source);
  return {
    ...result, stdout, stderr,
    output: new TextDecoder().decode(await readFuseFile(fs, "/output"))
  };
}

test("bundled neato renders each graph from stdin and files without changing its input", async () => {
  const source = "graph {a} graph {b}";
  const expected = 'graph {\n"a";\n}\ngraph {\n"b";\n}\n';
  for (const input of [[], ["-"], ["/graphs.dot"]]) {
    assert.deepEqual(await run(source, ["-Tcanon", ...input]), {
      exitCode: 0, stdout: expected, stderr: "", output: "keep"
    });
  }
  assert.deepEqual(await run(source, ["-Tcanon", "/graphs.dot", "-o", "/output"]), {
    exitCode: 0, stdout: "", stderr: "", output: expected
  });
  assert.deepEqual(await run("graph {a}", ["-Tcanon"]), {
    exitCode: 0, stdout: 'graph {\n"a";\n}\n', stderr: "", output: "keep"
  });
});

test("bundled neato preserves output when a later graph is invalid or exceeds the stream limit", async () => {
  for (const [source, diagnostic] of [
    ["graph {a} graph {b}", "output byte limit"],
    ["graph {a} garbage", "Expected graph"]
  ] as const) {
    const result = await run(source, ["-Tcanon", "-o", "/output"], 15);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.equal(result.output, "keep");
  }
});

test("bundled neato retains point positions and accepts value-less attributes", async () => {
  const source = 'graph { a [pos="0,0"]; b [pos="144,72"]; a -- b }';
  const result = await run(source, ["-n2", "-Gcustom", "-Tjson", "-o", "/output"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  const graph = JSON.parse(result.output);
  assert.equal(graph.custom, "true");
  const [a, b] = graph.objects.map((node: { pos: string }) => node.pos.split(",").map(Number));
  assert.ok(Math.abs(b[0] - a[0] - 144) < 0.001);
  assert.ok(Math.abs(b[1] - a[1] - 72) < 0.001);
  const invalid = await run("graph { a -- b }", ["-n2", "-o", "/output"]);
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.output, "keep");
});
