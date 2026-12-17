import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { unameCommands } from "../../src/commands/uname/index.js";

test("published uname omits unknown fields with --all and preserves explicit queries", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() })
    .use(unameCommands({ nodename: "sandbox", processor: "unknown", hardwarePlatform: "unknown" }));
  try {
    const result = await shell.exec("uname -api; uname -pi");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout,
      "Linux sandbox 6.6.0-sandbox-vfs #1 SMP Sandbox VFS-ish/GNU x86_64 GNU/Linux\nunknown unknown\n");
  } finally { await shell.dispose(); }
});
