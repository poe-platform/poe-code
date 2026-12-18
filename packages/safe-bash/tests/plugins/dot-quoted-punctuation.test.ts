import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot distinguishes quoted punctuation from syntax", async () => {
  let stdout = "", stderr = "";
  const result = await createDotCommand().execute({
    command: "dot", args: createCommandArguments(["-Tdot_json"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource('digraph { a "->" b; "{" -> b }'),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const graph = JSON.parse(stdout);
  assert.deepEqual(graph.objects.map((node: { name: string }) => node.name), ["a", "->", "b", "{"]);
  assert.deepEqual(graph.edges.map((edge: { tail: number; head: number }) => [edge.tail, edge.head]), [[3, 2]]);
});
