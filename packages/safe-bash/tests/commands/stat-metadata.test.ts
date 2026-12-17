import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { statCommands } from "../../src/commands/stat/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published stat preserves unknown birth times and special types through shell substitution", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new Uint8Array());
  const fs: FuseFileSystem = { ...memory, async lookup(...args) {
    const entry = await memory.lookup(...args);
    const attr = { ...entry.attr, type: "fifo" as const };
    delete attr.birthtimeNs;
    return { ...entry, attr };
  } };
  const shell = new Shell({ fs }).use(statCommands());
  try {
    const direct = await shell.exec("stat -c '%W|%w|%F' /file");
    assert.equal(direct.exitCode, 0, direct.stderr);
    assert.equal(direct.stdout, "0|-|fifo\n");
    assert.equal(direct.stderr, "");
    const substitution = await shell.exec('kind=$(stat -f "%HT" /file); stat --printf="$kind:%W\\n" /file');
    assert.equal(substitution.exitCode, 0, substitution.stderr);
    assert.equal(substitution.stdout, "Fifo:0\n");
    assert.equal(substitution.stderr, "");
  } finally { await shell.dispose(); }
});
