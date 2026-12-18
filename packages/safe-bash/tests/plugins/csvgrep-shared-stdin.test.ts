import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("published csvgrep preserves its header when match values share CSV stdin", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("csvgrep -cx -f-", { stdin: "x\na\n" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "x\n");
  assert.equal(result.stderr, "error: I/O operation on closed file\n");
});
