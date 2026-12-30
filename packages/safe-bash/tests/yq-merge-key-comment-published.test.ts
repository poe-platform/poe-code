import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { yqCommands } from "../src/commands/yq/index.js";

test("bundled yq preserves incoming key comments through Shell merges", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  const input = "name: oak\nkeep: 1\n---\n# right\nname: pine\nadded: 2\n";
  try {
    await writeFuseFile(fs, "/input.yaml", new TextEncoder().encode(input));
    const merged = await shell.exec("yq ea 'select(di == 0) * select(di == 1)' input.yaml");
    assert.deepEqual([merged.exitCode, merged.stdout, merged.stderr],
      [0, "# right\nname: pine\nkeep: 1\nadded: 2\n", ""]);
    const comment = await shell.exec("yq ea -o=json -I=0 'select(di == 0) * select(di == 1) | .name | key | head_comment' input.yaml");
    assert.deepEqual([comment.exitCode, comment.stdout, comment.stderr], [0, '"right"\n', ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.yaml")), input);
  } finally { await shell.dispose(); await fs.destroy(); }
});
