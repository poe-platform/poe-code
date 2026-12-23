import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { dfCommands } from "../../src/commands/df/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled df accepts named block sizes directly and during command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [
    { source: "disk", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 },
  ] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const direct = await shell.exec("df -Bh --output=size /");
  assert.equal(direct.exitCode, 0);
  assert.equal(direct.stdout, " Size\n 8.0K\n");
  assert.equal(direct.stderr, "");
  const substituted = await shell.exec('printf "[%s]" "$(df --block-size=s --output=size /)"');
  assert.equal(substituted.exitCode, 0);
  assert.equal(substituted.stdout, "[ Size\n 8.2k]");
  assert.equal(substituted.stderr, "");
});
