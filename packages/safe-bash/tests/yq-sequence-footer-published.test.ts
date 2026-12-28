import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { yqCommands } from "../src/commands/yq/index.js";

test("bundled yq preserves sequence document footers through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = new TextEncoder().encode("- id: 1\n- id: 1\n\n# footer\n");
  try {
    await writeFuseFile(fs, "/input.yaml", input);
    for (const [expression, yaml, footer] of [
      ["unique", "- id: 1\n# footer\n", "footer"],
      ["unique_by(.id)", "- id: 1\n# footer\n", "footer"],
      ["sort_by(.id)", "- id: 1\n- id: 1\n# footer\n", "footer"],
      ["reverse", "- id: 1\n- id: 1\n# footer\n", "footer"],
      [".", "- id: 1\n- id: 1\n\n# footer\n", "footer"],
      ["pick([0])", "- id: 1\n\n# footer\n", "footer"],
      ["group_by(.id)", "- - id: 1\n  - id: 1\n", ""],
    ]) {
      const result = await shell.exec(`yq '${expression}' input.yaml`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, yaml, ""], expression);
      const comment = await shell.exec(`yq -o=json -I=0 '${expression} | foot_comment' input.yaml`);
      assert.deepEqual([comment.exitCode, comment.stdout, comment.stderr], [0, `${JSON.stringify(footer)}\n`, ""], expression);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.yaml"), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
