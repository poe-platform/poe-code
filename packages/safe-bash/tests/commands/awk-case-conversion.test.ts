import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk converts Unicode through the shell and scopes C locale to its invocation", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    const result = await shell.exec(`LC_ALL=C awk 'BEGIN { print toupper("élève") }'; awk 'BEGIN { print tolower("ÉCOLE"), toupper("élève"); print toupper("ß") > "/result" }'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "éLèVE\nécole ÉLÈVE\n");
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), "ß\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
