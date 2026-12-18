import assert from "node:assert/strict";
import test from "node:test";
import { localeCommands } from "../../src/commands/locale/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published locale preserves usage status through shell execution and substitution", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(localeCommands());
  try {
    for (const command of ["LC_ALL=C locale --bad", "value=$(LC_ALL=C locale --bad)"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 64);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "locale: unrecognized option '--bad'\n");
    }
  } finally {
    await shell.dispose();
  }
});
