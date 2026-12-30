import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { yqCommands } from "../src/commands/yq/index.js";

test("bundled yq keeps immediate footers after block children on the root", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  try {
    for (const source of ["- id: 1\n- id: 2\n", "- - one\n  - two\n"]) {
      await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(`${source}# footer\n`));
      for (const [expression, expected] of [
        ['[foot_comment, (.[-1] | foot_comment)] | @json', '["footer",""]\n'],
        ['. foot_comment="new"', `${source}# new\n`],
        ['. foot_comment=""', source],
      ]) {
        const result = await shell.exec(`yq '${expression}' input.yaml`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
      }
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
