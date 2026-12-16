import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

test("bundled df portability ignores environment sizing directly and in substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [{
    source: "disk", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048,
    totalInodes: 10, usedInodes: 2,
  }] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const command of ["DF_BLOCK_SIZE=1M df -P", 'DF_BLOCK_SIZE=1M; printf "%s\\n" "$(df -P)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "Filesystem     1024-blocks  Used Available Capacity Mounted on\ndisk                     8     2         6      25% /\n");
  }
});
