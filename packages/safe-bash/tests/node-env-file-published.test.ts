import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { nodeCommands } from "../src/commands/node/index.js";

test("bundled node accepts extra whitespace after env-file export prefixes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(nodeCommands());
  try {
    await writeFuseFile(fs, "/settings.env", new TextEncoder().encode('export  A=one\nexport \tB="two # three" # comment\n'));
    const result = await shell.exec("node --env-file=settings.env -e 'console.log(JSON.stringify({A:process.env.A,B:process.env.B}))'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '{"A":"one","B":"two # three"}\n');
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
