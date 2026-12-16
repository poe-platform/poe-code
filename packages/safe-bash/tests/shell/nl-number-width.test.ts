import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { nlCommands } from "../../src/commands/nl/index.js";

test("bundled nl rejects number widths above INT_MAX before reading input", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: {} }).use(nlCommands());
  try {
    const invalid = await shell.exec("nl -w2147483648", { stdin: "" });
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("invalid number"), invalid.stderr);
    const valid = await shell.exec("nl -w1", { stdin: "A\n" });
    assert.equal(valid.exitCode, 0, valid.stderr);
    assert.equal(valid.stderr, "");
    assert.equal(valid.stdout, "1\tA\n");
  } finally { await shell.dispose(); }
});
