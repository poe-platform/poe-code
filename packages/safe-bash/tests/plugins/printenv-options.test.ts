import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printenvCommands } from "../../src/commands/printenv/index.js";

test("published printenv accepts abbreviated long options through the shell", async () => {
 const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { VALUE: "visible" } }).use(printenvCommands());
 try {
  const values = await shell.exec("printenv --nul VALUE");
  assert.equal(values.exitCode, 0, values.stderr);
  assert.equal(values.stdout, "visible\0");
  assert.equal(values.stderr, "");
  const help = await shell.exec("printenv --hel");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.equal(help.stdout, "Usage: printenv [-0|--null] [--] [NAME ...]\nPrint only the virtual command environment.\n");
  assert.equal(help.stderr, "");
 } finally { await shell.dispose(); }
});
