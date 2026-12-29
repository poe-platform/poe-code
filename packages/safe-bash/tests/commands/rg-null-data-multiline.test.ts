import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "safe-bash-contracts/filesystem";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("bundled rg retains NUL separators through multiline matching and redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(rgCommands());
  t.after(() => shell.dispose());
  for (const pattern of ["a.b", String.raw`a\x00b`, String.raw`a[\x00]b`]) {
    const result = await shell.exec(`rg -a -U --null-data -o '${pattern}' > /matches`, { stdin: "a\0b\0" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/matches")), Buffer.from("a\0b\0"));
  }
  const result = await shell.exec(String.raw`rg -a -U --null-data -o '(?P<base>.+)\.txt$'`, { stdin: "file.txt\0" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
});
