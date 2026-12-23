import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("published csvgrep succeeds on empty shared stdin and retains the real-header failure", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const empty = await shell.exec("csvgrep -c 1 -f -", { stdin: "" });
  assert.equal(empty.exitCode, 0);
  assert.equal(empty.stdout, "\n");
  assert.equal(empty.stderr, "");
  const header = await shell.exec("csvgrep -c 1 -f -", { stdin: "x\na\n" });
  assert.equal(header.exitCode, 1);
  assert.equal(header.stdout, "x\n");
  assert.equal(header.stderr, "ValueError: I/O operation on closed file.\n");
});
