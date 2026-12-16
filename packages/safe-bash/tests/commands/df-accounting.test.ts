import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

test("bundled df preserves negative availability in direct execution and substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [{
    source: "disk", target: "/", fstype: "vfs", totalBytes: 1000, usedBytes: 600,
    availableBytes: -100, totalInodes: 100, usedInodes: 60,
  }] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const command of ["df -B1 --output=avail,pcent /", 'printf "%s\\n" "$(df -B1 --output=avail,pcent /)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Avail Use%\n -100 120%\n");
    assert.equal(result.stderr, "");
  }
});

test("bundled df counts hard links once when deriving inode usage", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", Uint8Array.of(1));
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const before = await shell.exec("df --output=iused /");
  assert.equal(before.exitCode, 0, before.stderr);
  await linkFusePath(fs, "/file", "/alias");
  for (const command of ["df --output=iused /", 'printf "%s\\n" "$(df --output=iused /)"']) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, before.stdout);
    assert.equal(result.stderr, "");
  }
});
