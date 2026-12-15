import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { columnCommands } from "../../src/commands/column/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published column width hints survive shell input and redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(columnCommands());
  try {
    const result = await shell.exec("column -t -C name=A,width=5,strictwidth -C name=B > /table", { stdin: "a x\nbb y\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/table")), "A      B\na      x\nbb     y\n");
  } finally { await shell.dispose(); }
});
