import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { optionalCommands } from "../../src/lazy-optional.js";

test("bundled qrencode applies strictness only to explicit versions", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(optionalCommands({ commands: ["qrencode"] }));
  try {
    const result = await shell.exec(`qrencode -8 --strict-version -t ASCII -m 0 '${"x".repeat(30)}'`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    const rows = result.stdout.trimEnd().split("\n");
    assert.equal(rows.length, 25);
    assert.equal(rows[0]!.length, 50);

    const rejected = await shell.exec("qrencode --micro -v 1 -l M --strict-version -t SVG -o /qr.svg 1");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stderr, "Failed to encode the input data: Input data too large\n");
    assert.equal(rejected.stdout, "");
    await assert.rejects(readFuseFile(fs, "/qr.svg"), { code: "ENOENT" });
  } finally {
    await shell.dispose();
  }
});
