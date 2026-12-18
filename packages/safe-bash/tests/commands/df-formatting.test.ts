import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

test("bundled df aligns and sanitizes names directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [
    { source: "e\u0301\n磁", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048, totalInodes: 10 },
  ] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const command of ["df --output=source,target", 'printf "%s\\n" "$(df --output=source,target)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "Filesystem     Mounted on\ne\u0301?磁           /\n");
  }
});

test("bundled df marks an absent file operand directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [
    { source: "root", fstype: "vfs", target: "/", totalBytes: 10240, usedBytes: 1025, totalInodes: 10, usedInodes: 2 },
  ] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const command of ["df --output=file,target", 'printf "%s\\n" "$(df --output=file,target)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "File Mounted on\n-    /\n");
  }
});
