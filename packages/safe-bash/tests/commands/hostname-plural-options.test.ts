import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("published hostname accepts GNU plural options through the shell", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(hostnameCommands({
    hostname: "node.example", ipAddress: "192.0.2.17",
  }));
  try {
    const result = await shell.exec("hostname --aliases; hostname --ip-addresses; hostname --aliases-unknown");
    assert.equal(result.stdout, "node\n192.0.2.17\n");
    assert.equal(result.stderr, "hostname: unrecognized option '--aliases-unknown'\n");
    assert.equal(result.exitCode, 1);
  } finally {
    await shell.dispose();
  }
});
