import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot expands graph and edge names while preserving literal escapes", async () => {
  let stdout = "", stderr = "";
  const result = await createDotCommand().execute({
    command: "dot",
    args: createCommandArguments(["-Tsvg"]).args,
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: toByteSource(String.raw`digraph Named { label="\G"; a -> b [label="\T / \H / \E / \\E"] }`),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.ok(stdout.includes(">Named</text>"));
  assert.ok(stdout.includes(String.raw`>a / b / a-&gt;b / \E</text>`));
});
