import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell-entry.js";
import { getconfCommands } from "../../src/commands/getconf/index.js";

test("bundled getconf keeps portability constants independent of operating limits", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(getconfCommands({
    variables: { RE_DUP_MAX: 1024, BC_BASE_MAX: 1000 },
  }));
  t.after(() => shell.dispose());

  const result = await shell.exec("getconf _POSIX_AIO_LISTIO_MAX && getconf _POSIX_RE_DUP_MAX && getconf _POSIX2_RE_DUP_MAX && getconf RE_DUP_MAX && getconf POSIX2_BC_BASE_MAX && getconf BC_BASE_MAX");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "2\n255\n255\n1024\n99\n1000\n");
  assert.equal(result.stderr, "");

  const invalid = await shell.exec("getconf _POSIX_SYMLINK_MAX /missing");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "getconf: _POSIX_SYMLINK_MAX does not accept a pathname\n");
});
