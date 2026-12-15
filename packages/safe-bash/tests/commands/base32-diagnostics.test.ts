import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { base32Commands } from "../../src/commands/base32/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled base32 preserves GNU failures through shell execution and redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(base32Commands());
  try {
    const invalid = await shell.exec("base32 -wno > /encoded", { stdin: "foo" });
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "base32: invalid wrap size: 'no'\n");
    assert.deepEqual(await readFuseFile(fs, "/encoded"), new Uint8Array());

    const missing = await shell.exec("base32 missing");
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "base32: missing: No such file or directory\n");

    const usage = await shell.exec("base32 -x");
    assert.equal(usage.exitCode, 1);
    assert.equal(usage.stdout, "");
    assert.equal(usage.stderr, "base32: invalid option -- 'x'\nTry 'base32 --help' for more information.\n");

    const valid = await shell.exec("base32 -w0", { stdin: "foo" });
    assert.equal(valid.exitCode, 0);
    assert.equal(valid.stdout, "MZXW6===");
    assert.equal(valid.stderr, "");
  } finally {
    await shell.dispose();
  }
});
