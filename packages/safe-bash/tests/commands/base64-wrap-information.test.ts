import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { base64Commands } from "../../src/commands/base64/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled base64 validates wrap before later help", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(base64Commands());
  try {
    const invalid = await shell.exec("base64 -wno --help");
    assert.deepEqual([invalid.exitCode, invalid.stdout, invalid.stderr], [
      1, "", "base64: invalid wrap size: 'no'\n",
    ]);
    const help = await shell.exec("base64 -w0 --help -wno");
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.startsWith("Usage: base64 "));
  } finally {
    await shell.dispose();
  }
});
