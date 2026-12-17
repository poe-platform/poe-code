import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { rgCommands } from "../../src/commands/rg/index.js";

test("rg custom types work through the shell and preserve source files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.custom", new TextEncoder().encode("needle\n"));
  await writeFuseFile(fs, "/data.rs", new TextEncoder().encode("needle\n"));
  const shell = new Shell({ fs }).use(rgCommands());
  try {
    const result = await shell.exec("rg --type-clear rust --type-add 'rust:*.custom' -trust needle");
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: 0, stdout: "data.custom:needle\n", stderr: "",
    });
    const listed = await shell.exec("rg --type-add 'custom:*.custom' --type-list > types.txt");
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/types.txt")).includes("custom: *.custom\n"));
    const builtin = await shell.exec("rg -trust needle");
    assert.equal(builtin.stdout, "data.rs:needle\n");
    assert.equal(builtin.exitCode, 0, builtin.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/data.custom")), "needle\n");
  } finally { await shell.dispose(); }
});
