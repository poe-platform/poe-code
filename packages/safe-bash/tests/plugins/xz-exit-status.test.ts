import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem, xzCommands } from "../../src/index.js";

test("published XZ usage errors retain diagnostics and return error status", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(xzCommands());
  try {
    const invalid = await shell.exec("xz --not-an-option");
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "xz: unrecognized option '--not-an-option'\n");
    const version = await shell.exec("xz --robot --version");
    assert.equal(version.exitCode, 0);
    assert.equal(version.stderr, "");
    assert.equal(version.stdout, "XZ_VERSION=50080032\nLIBLZMA_VERSION=50080032\n");
  } finally { await shell.dispose(); }
});
