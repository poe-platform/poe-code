import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf distinguishes values, unavailable capabilities, and invalid names", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands());
  t.after(() => shell.dispose());

  const result = await shell.exec("getconf CHAR_MAX && getconf _POSIX_THREADS && getconf POSIX_V7_LP64_OFF64_CFLAGS && getconf POSIX_ALLOC_SIZE_MIN / && getconf POSIX_REC_MAX_XFER_SIZE / && getconf ARG_MAX");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "127\nundefined\n-m64\n4096\nundefined\n2097152\n");
  assert.equal(result.stderr, "");

  const missing = await shell.exec("getconf POSIX_REC_MAX_XFER_SIZE /missing");
  assert.equal(missing.exitCode, 3);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "getconf: pathconf: /missing: No such file or directory\n");

  const unknown = await shell.exec("getconf _POSIX_NOT_A_FEATURE");
  assert.equal(unknown.exitCode, 2);
  assert.equal(unknown.stdout, "");
  assert.equal(unknown.stderr, "getconf: Unrecognized variable `_POSIX_NOT_A_FEATURE'\n");
});
