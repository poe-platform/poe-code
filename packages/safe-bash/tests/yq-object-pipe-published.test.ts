import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { yqCommands } from "../src/commands/yq/index.js";

test("bundled yq evaluates object field pipelines through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = new TextEncoder().encode("a: [cat, dog]\nb: 7\n");
  try {
    await writeFuseFile(fs, "/input.yaml", input);
    for (const [expression, stdout] of [
      ['{"k": .a | length, "other": .b}', "k: 2\nother: 7\n"],
      ['{"k": .a | .[] | upcase, "other": .b}', "k: CAT\nother: 7\nk: DOG\nother: 7\n"],
      ['{"k": .a | length} | .k', "2\n"],
    ]) {
      const result = await shell.exec(`yq '${expression}' input.yaml`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], expression);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.yaml"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
