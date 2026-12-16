import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "safe-bash-contracts/filesystem";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";

test("bundled grep composes Perl groups and bounds recursion", async (t) => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(grepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("grep -oP '(?<word>(?>a|ab))(?&word)(?(word)b|c)' > /matches", { stdin: "aab ababc\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), "aab\n");
  const bounded = await shell.exec("grep -P '(?R)'", { stdin: "a\n" });
  assert.equal(bounded.exitCode, 2);
  assert.equal(bounded.stdout, "");
  assert.match(bounded.stderr, /PCRE recursion limit exceeded/);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), "aab\n");
});
