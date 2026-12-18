import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { dfCommands } from "../../src/commands/df/index.js";

test("bundled df admits widened tables and releases memory between commands", async t => {
  const fs = createMemoryFuseFileSystem();
  const base = { fstype: "vfs", totalBytes: 8192, usedBytes: 2048, totalInodes: 10, usedInodes: 2 };
  const shell = new Shell({ fs }).use(dfCommands({ mounts: [
    { ...base, source: "disk", target: "/" },
    { ...base, source: "wide-".repeat(100), target: "/wide" },
  ] }));
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await assert.rejects(shell.exec("df", { limits: { maxMemoryBytes: 4096 } }), { limit: "maxMemoryBytes" });
  const result = await shell.exec("df; df", { limits: { maxMemoryBytes: 16384 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = result.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 6);
  assert.deepEqual(lines.slice(0, 3), lines.slice(3));
});
