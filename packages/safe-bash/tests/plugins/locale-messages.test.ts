import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { localeCommands } from "../../src/commands/locale/index.js";

test("bundled C and POSIX locale message strings match GNU glibc", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(localeCommands());
  t.after(() => shell.dispose());
  // GNU glibc 2.39 C-messages.c: empty words, with working response expressions.
  for (const locale of ["C", "POSIX"]) {
    const result = await shell.exec(`LC_ALL=${locale} locale -k yesstr nostr yesexpr noexpr`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, 'yesstr=""\nnostr=""\nyesexpr="^[yY]"\nnoexpr="^[nN]"\n');
  }
  const plain = await shell.exec("LC_ALL=C locale yesstr nostr");
  assert.equal(plain.exitCode, 0, plain.stderr);
  assert.equal(plain.stderr, "");
  assert.equal(plain.stdout, "\n\n");
});
