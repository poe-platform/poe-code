import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cp honors affirmative locales and reports usage failures", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", new TextEncoder().encode("new"));
  await writeFuseFile(fs, "/target", new TextEncoder().encode("keep"));
  const shell = new Shell({ fs, env: { LC_ALL: "en_US.UTF-8" } }).use(cpCommands());
  try {
    const copied = await shell.exec("cp -i source target", { stdin: "+\n" });
    assert.equal(copied.exitCode, 0);
    assert.equal(copied.stdout, "");
    assert.equal(copied.stderr, "cp: overwrite 'target'? ");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "new");
    const declined = await shell.exec("LC_ALL=C cp -i source target", { stdin: "+\n" });
    assert.equal(declined.exitCode, 1);
    assert.equal(declined.stderr, "cp: overwrite 'target'? ");
    const invalid = await shell.exec("cp --bad source target");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "cp: unrecognized option '--bad'\nTry 'cp --help' for more information.\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "new");
  } finally { await shell.dispose(); }
});
