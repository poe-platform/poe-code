import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, idCommands } from "../src/index.js";

test("bundled id ignores name and real modifiers for configured context output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(idCommands({ context: "test_context" }));
  try {
    const result = await shell.exec("id -Znr && id --context --name --real --zero");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "test_context\ntest_context\0");
    assert.equal(result.stderr, "");
    const invalid = await shell.exec("id -Zg");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, 'id: cannot print "only" of more than one choice\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
