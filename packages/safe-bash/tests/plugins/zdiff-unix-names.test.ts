import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zdiffCommands } from "../../src/commands/zdiff/index.js";

test("bundled zdiff preserves control characters in operands and labels", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zdiffCommands());
  try {
    const name = "a\t\n\rb", archive = gzipSync("old\n");
    await writeFuseFile(fs, `/${name}.gz`, archive);
    await writeFuseFile(fs, `/${name}`, new TextEncoder().encode("new\n"));
    const result = await shell.exec(`zdiff -u -L '${name}' -L after '${name}.gz' '${name}'`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [
      1, `--- ${name}\n+++ after\n@@ -1 +1 @@\n-old\n+new\n`, "",
    ]);
    assert.deepEqual(await readFuseFile(fs, `/${name}.gz`), new Uint8Array(archive));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${name}`)), "new\n");
  } finally { await shell.dispose(); }
});
