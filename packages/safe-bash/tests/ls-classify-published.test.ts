import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { lsCommands } from "../src/commands/ls/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/shell.js";

test("bundled ls accepts classify modes and preserves prior indicators", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dir/sub", { recursive: true });
  await writeFuseFile(fs, "/dir/run", new Uint8Array());
  await setattrFusePath(fs, "/dir/run", { mode: 0o755 });
  await symlinkFusePath(fs, "run", "/dir/link");
  const shell = new Shell({ fs, cwd: "/dir" }).use(lsCommands());
  try {
    for (const [args, stdout] of [
      ["--classi=always", "link@\nrun*\nsub/\n"],
      ["--classify=auto", "link\nrun\nsub\n"],
      ["-F --classify=none", "link@\nrun*\nsub/\n"],
    ]) {
      const result = await shell.exec(`ls ${args}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
    }
  } finally { await shell.dispose(); }
});
