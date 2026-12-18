import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf resolves GNU aliases through the configured virtual profile", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands({
    variables: { _POSIX_VERSION: 2017, POSIX_V6_LP64_OFF64: 6, POSIX_V7_LP64_OFF64: 7 },
  }));
  t.after(() => shell.dispose());

  const result = await shell.exec("getconf VERSION && getconf V6_LP64_OFF64 && getconf V7_LP64_OFF64");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "2017\n6\n7\n");
  assert.equal(result.stderr, "");

  const invalid = await shell.exec("getconf VERSION /missing");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "getconf: VERSION does not accept a pathname\n");
});
