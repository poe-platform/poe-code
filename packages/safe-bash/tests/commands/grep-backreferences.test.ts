import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "safe-bash-contracts/filesystem";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";

test("published grep preserves BRE matches through shell quoting and redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(grepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec(String.raw`grep '\(a\)\1' >/matches`, { stdin: "aa\nab\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), "aa\n");
  const missing = await shell.exec(String.raw`grep -E '(b)\1' /matches`);
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "");
});
