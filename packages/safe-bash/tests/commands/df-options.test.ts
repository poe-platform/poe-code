import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

test("bundled df accepts GNU option prefixes and compatibility flags directly and in substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [
    { source: "disk", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 },
    { source: "memory", fstype: "tmpfs", target: "/tmp", totalBytes: 4096, usedBytes: 1024, totalInodes: 8, usedInodes: 1 },
  ] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const command of ["df -vFvfs --out=source", 'printf "%s\\n" "$(df -vFvfs --out=source)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "Filesystem\ndisk\n");
  }
  const result = await shell.exec("df --p");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "df: option '--p' is ambiguous; possibilities: '--portability' '--print-type'\nTry 'df --help' for more information.\n");
});
