import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { dfCommands } from "../../src/commands/df/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled df preserves block-size whitespace during direct execution and command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [
    { source: "disk", fstype: "vfs", target: "/", totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 },
  ] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const invalid = await shell.exec("df -B'8 '");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "df: invalid -B argument '8 '\n");
  const substituted = await shell.exec('printf "[%s]" "$(df --block-size=\'8\t\')"');
  assert.equal(substituted.exitCode, 0);
  assert.equal(substituted.stdout, "[]");
  assert.equal(substituted.stderr, "df: invalid --block-size argument '8\t'\n");
  const valid = await shell.exec('printf "[%s]" "$(df -B\' 8\' --output=size)"');
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "[8B-blocks\n     1024]");
  assert.equal(valid.stderr, "");
});
