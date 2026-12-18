import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { dfCommands } from "../../src/commands/df/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled df parses base-zero sizes directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [
    { source: "disk", fstype: "vfs", target: "/", totalBytes: 10240, usedBytes: 2048, totalInodes: 10, usedInodes: 2 },
  ] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const direct = await shell.exec("df -B010 --output=size");
  assert.equal(direct.exitCode, 0);
  assert.equal(direct.stdout, "8-blocks\n    1280\n");
  assert.equal(direct.stderr, "");
  const substituted = await shell.exec('printf "[%s]" "$(df --block-size=0x400 --output=size)"');
  assert.equal(substituted.exitCode, 0);
  assert.equal(substituted.stdout, "[1024-blocks\n         10]");
  assert.equal(substituted.stderr, "");
  const invalid = await shell.exec("df -B08");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "df: invalid -B argument '08'\n");
});
