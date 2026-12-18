import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, grepCommands } from "../src/index.js";

test("bundled grep preserves numeric values after abbreviated options", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(grepCommands());
  try {
    const pattern = await shell.exec("grep --regex -1", { stdin: "-1\n-C1\n" });
    assert.equal(pattern.exitCode, 0, pattern.stderr);
    assert.equal(pattern.stdout, "-1\n");
    assert.equal(pattern.stderr, "");
    const unlimited = await shell.exec("grep --max-c -1 a", { stdin: "a\na\n" });
    assert.equal(unlimited.exitCode, 0, unlimited.stderr);
    assert.equal(unlimited.stdout, "a\na\n");
    assert.equal(unlimited.stderr, "");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
