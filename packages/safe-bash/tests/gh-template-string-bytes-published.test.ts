import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands } from "../src/index.js";

test("bundled gh templates measure and index UTF-8 string bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ghCommands({ http: async () => ({
    status: 200, headers: {}, body: new TextEncoder().encode('{"word":"é😀"}'),
  }) }));
  try {
    const result = await shell.exec(`gh api probe --template '{{len .word}}:{{index .word 0}}:{{index .word 5}}\n'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "6:195:128\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
