import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf preserves GNU listing columns and error status through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands());
  t.after(() => shell.dispose());

  const listing = await shell.exec("getconf -a");
  assert.equal(listing.exitCode, 0);
  assert.equal(listing.stderr, "");
  assert.ok(listing.stdout.split("\n").includes("ARG_MAX                            2097152"));

  const missing = await shell.exec("getconf NAME_MAX /missing");
  assert.equal(missing.exitCode, 3);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "getconf: pathconf: /missing: No such file or directory\n");

  const valid = await shell.exec("getconf NAME_MAX /");
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "255\n");
  assert.equal(valid.stderr, "");
});
