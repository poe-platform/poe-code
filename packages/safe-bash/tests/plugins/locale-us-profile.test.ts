import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { localeCommands } from "../../src/commands/locale/index.js";

test("bundled locale resolves numeric and monetary profiles independently of character encoding", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(localeCommands());
  try {
    const result = await shell.exec('LANG=en_US.UTF-8 LC_CTYPE=C locale -k currency_symbol thousands_sep grouping');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, 'currency_symbol="$"\nthousands_sep=","\ngrouping=3\n');
    const fallback = await shell.exec('LC_ALL=missing locale -k currency_symbol');
    assert.equal(fallback.exitCode, 0);
    assert.equal(fallback.stdout, 'currency_symbol=""\n');
    assert.equal(fallback.stderr, "locale: Cannot set LC_CTYPE to default locale: No such file or directory\n"
      + "locale: Cannot set LC_MESSAGES to default locale: No such file or directory\n"
      + "locale: Cannot set LC_ALL to default locale: No such file or directory\n");
  } finally { await shell.dispose(); }
});
