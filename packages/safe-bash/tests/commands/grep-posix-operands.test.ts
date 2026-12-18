import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "safe-bash-contracts/filesystem";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";

test("bundled grep honors an empty POSIXLY_CORRECT shell assignment", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(grepCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/a", new TextEncoder().encode("alpha\nbeta\nALPHA\n"));
  await writeFuseFile(fs, "/-2", new TextEncoder().encode("a\n"));
  const result = await shell.exec("POSIXLY_CORRECT= grep -e a /a -2", { cwd: "/" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/a:alpha\n/a:beta\n-2:a\n");
  const control = await shell.exec("grep -e a /a -2", { cwd: "/" });
  assert.equal(control.exitCode, 0, control.stderr);
  assert.equal(control.stderr, "");
  assert.equal(control.stdout, "alpha\nbeta\nALPHA\n");
});
