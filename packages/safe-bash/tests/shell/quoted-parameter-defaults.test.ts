import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

// Recorded GNU Bash default-word behavior; reference commands are not run in tests.
const cases = [
  ['say "${x:-C:\\reports\\new}"', 'C:\\reports\\new\n'],
  ['say "${x:-\\d+\\.txt}"', '\\d+\\.txt\n'],
  ['say "${x:-\\$HOME|\\\\|\\\"|end\\}}"', '$HOME|\\|"|end}\n'],
  ['say "${x:-${y:-C:\\reports\\new}}"', 'C:\\reports\\new\n'],
  ['say ${x:-C:\\reports\\new}', 'C:reportsnew\n'],
  ['say "${x:-one\\\ntwo}"', 'onetwo\n'],
] as const;

for (const [source, stdout] of cases) {
  test(`parameter default escapes: ${source}`, async () => {
    const { shell } = setup();
    try {
      const result = await shell.exec(source);
      assert.equal(result.stdout, stdout);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    } finally { await shell.dispose(); }
  });
}

test("quoted assignment defaults retain backslashes in variables and files", async () => {
  const { shell, fs } = setup();
  try {
    const result = await shell.exec('say "${x:=C:\\reports\\new}" > /saved; say "$x"');
    assert.equal(result.stdout, 'C:\\reports\\new\n');
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/saved")), 'C:\\reports\\new\n');
  } finally { await shell.dispose(); }
});
