import assert from "node:assert/strict";
import test from "node:test";
import { jqCommands } from "../src/commands/jq/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled jq shares its output budget with runtime diagnostics", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" })
    .use(jqCommands({ limits: { maxOutputBytes: 100 } }));
  t.after(() => shell.dispose());
  const input = JSON.stringify("a".repeat(80));
  const result = await shell.exec(`jq -c '., error("x")'`, { stdin: input });
  assert.equal(result.stdout, `${input}\n`);
  assert.equal(result.stderr, "jq: maxOutputBytes limit exceeded\n");
  assert.equal(result.exitCode, 5);
});
