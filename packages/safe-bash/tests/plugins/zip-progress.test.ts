import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, Shell } from "../../src/index.js";
import { zipCommands } from "../../src/commands/zip/index.js";

test("zip plugin exposes native progress and categorized diagnostics", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(zipCommands());
  try {
    await writeFuseFile(fs, "/input", new Uint8Array([97]));
    const created = await shell.exec("zip -0 -ds 32k a.zip input");
    assert.equal(created.exitCode, 0);
    assert.equal(created.stdout, "  adding: input . (stored 0%)\n");
    assert.equal(created.stderr, "");
    assert.ok((await readFuseFile(fs, "/a.zip")).length > 1);
    await writeFuseFile(fs, "/bad.zip", new TextEncoder().encode("invalid"));
    const invalid = await shell.exec("zip bad.zip input");
    assert.equal(invalid.exitCode, 3);
    assert.match(invalid.stdout, /zip error: Zip file structure invalid \(bad.zip\)/);
    assert.equal(invalid.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/bad.zip")), "invalid");
  } finally { await shell.dispose(); }
});
