import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvgrepCommands } from "../../src/commands/csvgrep/index.js";

for (const input of ["x\n", "x\na\n"]) test(`published csvgrep reports a closed shared stdin: ${JSON.stringify(input)}`, async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("csvgrep -cx -f-", { stdin: input });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "x\n");
  assert.equal(result.stderr, "ValueError: I/O operation on closed file.\n");
});
