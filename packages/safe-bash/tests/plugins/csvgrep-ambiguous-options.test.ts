import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("published csvgrep lists every ambiguous option through shell redirection", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("csvgrep --n 2>&1", { stdin: "x\na\n" });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout,
    "error: ambiguous option: --n could match --no-doublequote, --no-header-row, --names\n");
  assert.equal(result.stderr, "");
});
