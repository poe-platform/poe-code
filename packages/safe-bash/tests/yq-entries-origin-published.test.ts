import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { yqCommands } from "../src/commands/yq/index.js";

test("bundled yq preserves source boundaries and omits derived entry boundaries", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  try {
    await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode("a: 1\n---\na: 2\n"));
    for (const [expression, expected] of [
      ["to_entries | from_entries", "a: 1\na: 2\n"],
      ["with_entries(.)", "a: 1\na: 2\n"],
      [".a", "1\n---\n2\n"],
    ]) {
      const result = await shell.exec(`yq '${expression}' input.yaml`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
