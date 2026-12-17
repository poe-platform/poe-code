import assert from "node:assert/strict";
import test from "node:test";
import { statCommands } from "../../src/commands/stat/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("stat BSD options work through the shell and command substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(statCommands());
  try {
    const direct = await shell.exec("stat -n -f '%HT:%SHp/%SMp/%SLp' /");
    assert.equal(direct.exitCode, 0, direct.stderr);
    assert.equal(direct.stdout, "Directory:rwx/r-x/r-x");
    assert.equal(direct.stderr, "");
    const substitution = await shell.exec('value=$(stat -f literal /); stat -n -f "$value" /');
    assert.equal(substitution.exitCode, 0, substitution.stderr);
    assert.equal(substitution.stdout, "literal");
    assert.equal(substitution.stderr, "");
    const missing = await shell.exec("stat -nq -f '%@:%HT' /missing /");
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.stdout, "2:Directory");
    assert.equal(missing.stderr, "");
  } finally { await shell.dispose(); }
});
