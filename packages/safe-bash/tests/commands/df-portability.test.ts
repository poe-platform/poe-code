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

test("bundled df uses human headers with POSIX options directly and in substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [{
    source: "disk", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048,
    totalInodes: 10, usedInodes: 2,
  }] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const command of ["df -Ph", 'printf "%s\\n" "$(df -Ph)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "Filesystem      Size  Used Avail Use% Mounted on\ndisk            8.0K  2.0K  6.0K  25% /\n");
  }
});
