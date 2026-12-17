import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { nodeCommands } from "../../src/commands/node/browser.js";
import { contractRuntime } from "../commands/safejs/helpers.js";

test("injected Node help honors the bundled bridge output quota", async () => {
  const fs = createMemoryFuseFileSystem();
  const runtime = contractRuntime(async () => assert.fail("help must not run guest code"));
  const shell = new Shell({ fs }).use(nodeCommands({ runtime, limits: { maxOutputBytes: 0 } }));
  try {
    const limited = await shell.exec("node --help");
    assert.equal(limited.exitCode, 124);
    assert.equal(limited.stdout, "");
    assert.equal(limited.stderr, "node: SafeJS command limit exceeded: maxOutputBytes\n");
    shell.use(nodeCommands({ runtime, replace: true }));
    const unlimited = await shell.exec("node --help");
    assert.equal(unlimited.exitCode, 0, unlimited.stderr);
    assert.equal(unlimited.stderr, "");
    assert.ok(unlimited.stdout.startsWith("Usage: node "));
  } finally { await shell.dispose(); await fs.destroy(); }
});
