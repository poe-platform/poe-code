import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { base32Commands } from "../../src/commands/base32/index.js";
import { Shell } from "../../src/shell/index.js";

test("Base32 decoding redirects only complete groups and preserves failure status", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(base32Commands());
  try {
    const invalid = await shell.exec("base32 -d > /decoded", { stdin: "MZXW6YTBMY" });
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, "base32: invalid input\n");
    assert.deepEqual(await readFuseFile(fs, "/decoded"), new TextEncoder().encode("fooba"));

    const valid = await shell.exec("base32 -d", { stdin: "MZXW6===" });
    assert.equal(valid.exitCode, 0);
    assert.equal(valid.stdout, "foo");
    assert.equal(valid.stderr, "");
  } finally {
    await shell.dispose();
  }
});
