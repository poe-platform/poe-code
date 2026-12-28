import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell, ghCommands, jqCommands } from "../src/index.js";

test("bundled gh renders jq nulls as empty lines while standalone jq preserves null", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(ghCommands({ http: async () => ({
    status: 200, headers: {}, body: new TextEncoder().encode('[null,"text",null]'),
  }) })).use(jqCommands());
  try {
    const gh = await shell.exec("gh api probe --jq '.[]'");
    assert.equal(gh.exitCode, 0, gh.stderr);
    assert.equal(gh.stderr, "");
    assert.equal(gh.stdout, "\ntext\n\n");
    const jq = await shell.exec(`jq -nr '[null,"text",null][]'`);
    assert.equal(jq.exitCode, 0, jq.stderr);
    assert.equal(jq.stderr, "");
    assert.equal(jq.stdout, "null\ntext\nnull\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
