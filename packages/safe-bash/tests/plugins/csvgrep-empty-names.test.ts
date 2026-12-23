import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("published csvgrep preserves the empty names diagnostic through shell redirection", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("csvgrep --names --zero -l 2>&1", { stdin: "" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "StopIteration: \n");
  assert.equal(result.stderr, "");
});
