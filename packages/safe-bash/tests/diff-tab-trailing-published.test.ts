import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { diffCommands } from "../src/commands/diff/index.js";

test("published diff preserves nontrailing tabs with -E -Z", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LC_ALL: "C.UTF-8" } }).use(diffCommands());
  try {
    await writeFuseFile(fs, "/left", new TextEncoder().encode("a\tX\n"));
    await writeFuseFile(fs, "/right", new TextEncoder().encode("a       X\n"));
    const result = await shell.exec("diff -E -Z left right");
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(result.stdout, "1c1\n< a\tX\n---\n> a       X\n");
    assert.equal(result.stderr, "");
    const control = await shell.exec("diff -E left right");
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(control.stdout, "");
    assert.equal(control.stderr, "");
  } finally { await shell.dispose(); await fs.destroy(); }
});
