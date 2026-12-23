import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { dfCommands } from "../../src/commands/df/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled df rejects malformed block sizes directly and during command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(printfCommands()).use(dfCommands({ mounts: [
    { source: "disk", fstype: "vfs", target: "/", totalBytes: 1024000, usedBytes: 0, totalInodes: 10, usedInodes: 0 },
  ] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const size of ["1Ki", "1B", "1Kb"]) {
    const invalid = await shell.exec(`df -B${size}`);
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.equal(invalid.stderr, `df: invalid -B argument '${size}'\n`);
  }
  for (const size of ["1iB", "1b", "1KIB"]) {
    const substituted = await shell.exec(`printf "[%s]" "$(df --block-size=${size})"`);
    assert.equal(substituted.exitCode, 0);
    assert.equal(substituted.stdout, "[]");
    assert.equal(substituted.stderr, `df: invalid --block-size argument '${size}'\n`);
  }
  const valid = await shell.exec("df -B1KiB --output=size");
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "1K-blocks\n     1000\n");
  assert.equal(valid.stderr, "");
});
