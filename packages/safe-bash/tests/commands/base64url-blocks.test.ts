import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { basencCommands } from "../../src/commands/basenc/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled basenc rejects only the Base64url block containing a forbidden symbol", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(basencCommands());
  try {
    const rejected = await shell.exec("basenc --base64url -d", { stdin: "Zg==/" });
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.equal(rejected.stderr, "basenc: invalid input\n");

    const prefix = await shell.exec("basenc --base64url -d", { stdin: "Zg==".repeat(1401) + "+" });
    assert.equal(prefix.exitCode, 1);
    assert.equal(prefix.stdout, "f".repeat(1400));

    const filtered = await shell.exec("basenc --base64url -di", { stdin: "Zg==+/" });
    assert.equal(filtered.exitCode, 0);
    assert.equal(filtered.stdout, "f");
    assert.equal(filtered.stderr, "");
  } finally {
    await shell.dispose();
  }
});
