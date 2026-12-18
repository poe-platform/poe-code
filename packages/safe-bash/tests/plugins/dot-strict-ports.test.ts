import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot routes repeated strict edges through their final ports", async () => {
  let stdout = "", stderr = "";
  const result = await createDotCommand().execute({
    command: "dot",
    args: createCommandArguments(["-Tplain-ext"]).args,
    cwd: "/",
    env: {},
    fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource('strict digraph { a [shape=record,label="<p> old|<r> new"]; b [shape=record,label="<q> old|<t> new"]; a:p -> b:q; a:r -> b:t }'),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0);
  assert.equal(stderr, "");
  const edges = stdout.split("\n").filter(line => line.startsWith("edge "));
  assert.equal(edges.length, 1);
  assert.ok(edges[0]!.startsWith('edge "a:r" "b:t" '));
});
