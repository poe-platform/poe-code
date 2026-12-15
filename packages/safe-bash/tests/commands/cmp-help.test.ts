import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { cmpCommands } from "../../src/commands/cmp/index.js";

test("bundled cmp exposes GNU help and retains its virtual version identity", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(cmpCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("cmp --help");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("SKIP values may be followed by the following multiplicative suffixes:\n"));
  assert.ok(result.stdout.includes("Exit status is 0 if inputs are the same, 1 if different, 2 if trouble.\n"));
  assert.ok(result.stdout.endsWith("General help using GNU software: <https://www.gnu.org/gethelp/>\n"));
  const version = await shell.exec("cmp --version");
  assert.equal(version.exitCode, 0);
  assert.equal(version.stderr, "");
  assert.equal(version.stdout, "cmp (virtual-bash, GNU diffutils 3.12 profile)\n");
});
