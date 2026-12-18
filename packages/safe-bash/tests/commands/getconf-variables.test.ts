import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf resolves LOGNAME_MAX to the configured login name limit", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands({
    variables: { LOGIN_NAME_MAX: 17 },
  }));
  t.after(() => shell.dispose());

  const result = await shell.exec("getconf LOGNAME_MAX && getconf LOGIN_NAME_MAX");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "17\n17\n");
  assert.equal(result.stderr, "");
});

test("bundled getconf rejects inherited names and retains system variables", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands());
  t.after(() => shell.dispose());

  const invalid = await shell.exec("getconf toString");
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "getconf: Unrecognized variable `toString'\n");

  const valid = await shell.exec("getconf PAGE_SIZE");
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "4096\n");
  assert.equal(valid.stderr, "");
});

test("bundled getconf resolves path-feature aliases with canonical overrides", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands({
    variables: { _POSIX_CHOWN_RESTRICTED: 7 },
  }));
  t.after(() => shell.dispose());

  const valid = await shell.exec("getconf CHOWN_RESTRICTED /");
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "7\n");
  assert.equal(valid.stderr, "");

  const missing = await shell.exec("getconf CHOWN_RESTRICTED /missing");
  assert.equal(missing.exitCode, 3);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "getconf: pathconf: /missing: No such file or directory\n");
});
