import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { hostnameCommands } from "../../src/commands/hostname/index.js";

test("published hostname recognizes informational clusters without changing shell identity", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(hostnameCommands({ allowSet: true }));
  try {
    assert.equal((await shell.exec("hostname original")).exitCode, 0);
    for (const flag of ["V", "h", "?"]) {
      const standalone = await shell.exec(`hostname -${flag}`);
      const clustered = await shell.exec(`hostname -s${flag} changed`);
      assert.equal(clustered.exitCode, 0);
      assert.equal(clustered.stdout, standalone.stdout);
      assert.equal(clustered.stderr, "");
    }
    assert.equal((await shell.exec("hostname")).stdout, "original\n");
  } finally {
    await shell.dispose();
  }
});
