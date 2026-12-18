import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot extends unclipped endpoints to their node centers", async () => {
  let stdout = "", stderr = "";
  const result = await createDotCommand().execute({
    command: "dot", args: createCommandArguments(["-Tplain"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource("digraph { a -> b [headclip=false,tailclip=false] }"),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const records = stdout.trim().split("\n").map(line => line.split(" "));
  const nodes = records.filter(record => record[0] === "node");
  const edge = records.find(record => record[0] === "edge")!;
  assert.equal(nodes.length, 2);
  const points = Number(edge[3]);
  assert.ok(points >= 2);
  assert.deepEqual(edge.slice(4, 6), nodes[0]!.slice(2, 4));
  assert.deepEqual(edge.slice(4 + (points - 1) * 2, 6 + (points - 1) * 2), nodes[1]!.slice(2, 4));
});
