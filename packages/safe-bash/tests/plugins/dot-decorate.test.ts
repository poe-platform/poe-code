import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDotCommand } from "../../src/commands/dot/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("bundled dot connects decorated edge labels and preserves the output limit", async () => {
  const run = async (decorate: boolean, maxOutputBytes = 16777216) => {
    let stdout = "", stderr = "";
    const result = await createDotCommand({ limits: { maxOutputBytes } }).execute({
      command: "dot", args: createCommandArguments(["-Tsvg"]).args,
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: toByteSource(`digraph { a -> b [label="X",decorate=${decorate}] }`),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stdout, stderr };
  };
  const decorated = await run(true);
  assert.equal(decorated.exitCode, 0, decorated.stderr);
  assert.ok(decorated.stdout.includes("<polyline"));
  assert.ok(decorated.stdout.includes(">X</text>"));
  assert.ok(!(await run(false)).stdout.includes("<polyline"));
  const bytes = new TextEncoder().encode(decorated.stdout).length;
  assert.deepEqual(await run(true, bytes), decorated);
  const limited = await run(true, bytes - 1);
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderr.includes("output byte limit exceeded"));
});
