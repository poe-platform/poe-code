import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

const root = { source: "root", target: "/", fstype: "vfs", totalBytes: 8192, totalInodes: 10 };

test("bundled df selects the containing mount through Shell and command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [{ ...root, source: "nested", target: "/nested" }, root] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const command of ["df --output=source / /nested", 'printf "%s\\n" "$(df --output=source / /nested)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Filesystem\nroot\nnested\n");
    assert.equal(result.stderr, "");
  }
});

test("bundled df returns a command failure for an empty mount table", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(dfCommands({ mounts: [] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("df /");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "df: /: cannot find mount point\n");
});
