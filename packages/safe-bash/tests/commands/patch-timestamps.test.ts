import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { patchCommands } from "../../src/commands/patch/index.js";

test("published patch preserves nanosecond timestamps through shell execution and reversal", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/target", new TextEncoder().encode("old\n"));
  const entry = await resolveFusePath(fs, "/target");
  await fs.setattr!(entry.ino, { mtimeNs: 1704067200123456789n });
  const shell = new Shell({ fs }).use(patchCommands());
  t.after(() => shell.dispose());
  const stdin = "--- target\t2024-01-01 00:00:00.123456789 +0000\n+++ target\t2024-01-02 00:00:00.987654321 +0000\n@@ -1 +1 @@\n-old\n+new\n";
  for (const [command, time, content] of [
    ["patch -Z", 1704153600987654321n, "new\n"],
    ["patch -T -R", 1704067200123456789n, "old\n"],
  ] as const) {
    const result = await shell.exec(command, { stdin });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "patching file target\n", ""]);
    const stat = (await resolveFusePath(fs, "/target")).attr;
    assert.equal(stat.mtimeNs, time);
    assert.equal(stat.atimeNs, time);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), content);
  }
});
