import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "safe-bash-contracts/filesystem";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";
import { searchCommands } from "../../src/commands/search/index.js";

for (const command of ["grep", "rg"]) {
  test(`bundled ${command} selects isolated punctuation in whole-word VM searches`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(grepCommands({ ergonomicRegex: true })).use(searchCommands());
    t.after(() => shell.dispose());
    for (const flags of ["-aw", "-aFw"]) {
      const selected = await shell.exec(`${command} ${flags} @ > /matches`, { stdin: " @ \na@\n@b\n" });
      assert.equal(selected.exitCode, 0, selected.stderr);
      assert.equal(selected.stdout, "");
      assert.equal(selected.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), " @ \n");
      const rejected = await shell.exec(`${command} ${flags} @`, { stdin: "a@\n@b\n" });
      assert.equal(rejected.exitCode, 1);
      assert.equal(rejected.stdout, "");
      assert.equal(rejected.stderr, "");
    }
  });
}
