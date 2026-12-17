import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { xxdCommands } from "../../src/commands/xxd/index.js";

test("xxd exposes usage, input and output statuses through the shell", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(xxdCommands());
  try {
    for (const [script, expected] of [["xxd -Z", 1], ["xxd /missing", 2], ["xxd - /missing/output", 3]] as const) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, expected);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.startsWith("xxd: "));
    }
  } finally {
    await shell.dispose();
  }
});
