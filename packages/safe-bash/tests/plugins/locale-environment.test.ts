import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { localeCommands } from "../../src/commands/locale/index.js";

test("bundled locale preserves environment assignments through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(localeCommands());
  t.after(() => shell.dispose());
  const report = await shell.exec("unset LANG LC_ALL LC_CTYPE; locale");
  assert.equal(report.exitCode, 0, report.stderr);
  assert.equal(report.stderr, "");
  assert.equal(report.stdout, 'LANG=\nLC_CTYPE="POSIX"\nLC_NUMERIC="POSIX"\nLC_TIME="POSIX"\n'
    + 'LC_COLLATE="POSIX"\nLC_MONETARY="POSIX"\nLC_MESSAGES="POSIX"\nLC_PAPER="POSIX"\n'
    + 'LC_NAME="POSIX"\nLC_ADDRESS="POSIX"\nLC_TELEPHONE="POSIX"\nLC_MEASUREMENT="POSIX"\n'
    + 'LC_IDENTIFICATION="POSIX"\nLC_ALL=\n');
  const empty = await shell.exec("LANG=C.UTF-8 LC_CTYPE='' locale");
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stderr, "");
  assert.ok(empty.stdout.startsWith('LANG=C.UTF-8\nLC_CTYPE=\nLC_NUMERIC="C.UTF-8"\n'));
  const escaped = await shell.exec("LANG='a$b' LC_ALL=C locale");
  assert.equal(escaped.exitCode, 0, escaped.stderr);
  assert.equal(escaped.stderr, "");
  assert.ok(escaped.stdout.startsWith('LANG=a\\$b\nLC_CTYPE="C"\n'));
  const format = await shell.exec("locale -ck");
  assert.equal(format.exitCode, 0, format.stderr);
  assert.equal(format.stderr, "");
  assert.equal(format.stdout, "");
  const keyword = await shell.exec("LC_ALL=C locale -k charmap");
  assert.equal(keyword.exitCode, 0, keyword.stderr);
  assert.equal(keyword.stderr, "");
  assert.equal(keyword.stdout, 'charmap="ANSI_X3.4-1968"\n');
});
