import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { localeCommands } from "../../src/commands/locale/index.js";

test("bundled locale exposes category data and respects per-command locale settings", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(localeCommands());
  t.after(() => shell.dispose());
  const paper = await shell.exec("LC_ALL=C locale -ck LC_PAPER");
  assert.equal(paper.exitCode, 0, paper.stderr);
  assert.equal(paper.stderr, "");
  assert.equal(paper.stdout, 'LC_PAPER\nheight=297\nwidth=210\npaper-codeset="ANSI_X3.4-1968"\n');
  const keywords = await shell.exec("LC_ALL=C locale frac_digits mon_decimal_point era alt_digits decimal_point");
  assert.equal(keywords.exitCode, 0, keywords.stderr);
  assert.equal(keywords.stderr, "");
  assert.equal(keywords.stdout, "-1\n\n\n\n.\n");
  const mixed = await shell.exec("LANG=C.UTF-8 LC_PAPER=C locale -k charmap paper-codeset");
  assert.equal(mixed.exitCode, 0, mixed.stderr);
  assert.equal(mixed.stderr, "");
  assert.equal(mixed.stdout, 'charmap="UTF-8"\npaper-codeset="ANSI_X3.4-1968"\n');
  const unknown = await shell.exec("LC_ALL=C locale -k charmap toString decimal_point");
  assert.equal(unknown.exitCode, 1);
  assert.equal(unknown.stderr, 'locale: unknown name "toString"\n');
  assert.equal(unknown.stdout, 'charmap="ANSI_X3.4-1968"\n');
});
