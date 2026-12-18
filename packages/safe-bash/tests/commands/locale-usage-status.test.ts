import assert from "node:assert/strict";
import test from "node:test";
import { localeCommands } from "../../src/commands/locale/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published locale preserves usage status through shell execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(localeCommands());
  try {
    for (const command of ["LC_ALL=C locale --bad", "value=$(LC_ALL=C locale --bad)"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 64);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "locale: unrecognized option '--bad'\n");
    }
  } finally {
    await shell.dispose();
  }
});

test("published locale accepts GNU option forms and reports virtual metadata through the shell", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(localeCommands());
  try {
    const usage = await shell.exec("locale --u");
    assert.equal(usage.exitCode, 0);
    assert.equal(usage.stderr, "");
    assert.equal(usage.stdout, "Usage: locale [-ckv?V] [--category-name] [--keyword-name] [--verbose] [--help]\n"
      + "            [--usage] [--version] NAME\n  or:  locale [OPTION...] [-a|-m]\n");
    const query = await shell.exec("locale --cat --k charmap");
    assert.equal(query.exitCode, 0);
    assert.equal(query.stderr, "");
    assert.equal(query.stdout, 'LC_CTYPE\ncharmap="ANSI_X3.4-1968"\n');
    const version = await shell.exec("locale -cV");
    assert.equal(version.exitCode, 0);
    assert.equal(version.stderr, "");
    assert.equal(version.stdout, "locale (Sandbox VFS-ish/GNU libc) 2.39\n");
    const verbose = await shell.exec("locale -av");
    assert.equal(verbose.exitCode, 0);
    assert.equal(verbose.stderr, "");
    assert.ok(verbose.stdout.includes("profile: virtual\n"));
    assert.ok(verbose.stdout.includes("    title | C locale\n"));
    assert.ok(!verbose.stdout.includes("archive:"));
    assert.ok(!verbose.stdout.includes("directory:"));
  } finally {
    await shell.dispose();
  }
});
