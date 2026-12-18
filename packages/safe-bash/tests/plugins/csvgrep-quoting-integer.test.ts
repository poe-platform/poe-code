import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

test("published csvgrep normalizes quoting integers through shell argument transport", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const valid = await shell.exec("csvgrep -cx -ma --quoting=' +٠_0 '", { stdin: "x\na\nb\n" });
  assert.equal(valid.exitCode, 0, valid.stderr);
  assert.equal(valid.stdout, "x\na\n");
  assert.equal(valid.stderr, "");
  const invalid = await shell.exec("csvgrep -cx -ma --quoting=0x0", { stdin: "x\na\n" });
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "error: Invalid quoting value\n");
});
