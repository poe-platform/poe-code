import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf resolves the standard LP64 profile name with its configured value", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands({
    variables: { POSIX_V7_LP64_OFF64: 17 },
  }));
  t.after(() => shell.dispose());

  const result = await shell.exec("getconf _POSIX_V7_LP64_OFF64 && getconf POSIX_V7_LP64_OFF64");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "17\n17\n");
  assert.equal(result.stderr, "");
});
