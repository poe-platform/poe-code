import assert from "node:assert/strict";
import test from "node:test";
import { sedCommands } from "../src/commands/sed/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled sed uses GNU version-string ordering", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(sedCommands());
  try {
    const accepted = await shell.exec("sed 'v 4.09.1;s/a/b/'", { stdin: "a\n" });
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.equal(accepted.stdout, "b\n");
    assert.equal(accepted.stderr, "");
    const rejected = await shell.exec("sed 'v 4.9a;s/a/b/'", { stdin: "a\n" });
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.match(rejected.stderr, /expected newer version of sed/);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
