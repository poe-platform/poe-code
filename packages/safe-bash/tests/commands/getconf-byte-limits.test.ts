import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf exposes signed and unsigned byte limits", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands());
  t.after(() => shell.dispose());

  const result = await shell.exec("getconf SCHAR_MAX && getconf SCHAR_MIN && getconf UCHAR_MAX && getconf CHAR_BIT");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "127\n-128\n255\n8\n");
  assert.equal(result.stderr, "");

  const invalid = await shell.exec("getconf UCHAR_MAX /missing");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "getconf: UCHAR_MAX does not accept a pathname\n");
});
