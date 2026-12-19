import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { xmllintCommands } from "../../src/commands/xmllint/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published xmllint reports missing inputs and validates existing files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/good.xml", new TextEncoder().encode("<r/>"));
  const shell = new Shell({ fs, cwd: "/" }).use(xmllintCommands());
  try {
    const missing = await shell.exec("xmllint --noout /missing.xml");
    assert.deepEqual([missing.exitCode, missing.stdout, missing.stderr],
      [1, "", 'warning: failed to load external entity "/missing.xml"\n']);
    const good = await shell.exec("xmllint --noout /good.xml");
    assert.deepEqual([good.exitCode, good.stdout, good.stderr], [0, "", ""]);
  } finally {
    await shell.dispose();
  }
});
