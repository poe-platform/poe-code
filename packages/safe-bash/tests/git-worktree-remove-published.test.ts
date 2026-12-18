import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git removes linked worktree files and registration", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    await mkdirFusePath(fs, "/repo", { recursive: true });
    await writeFuseFile(fs, "/repo/file", new TextEncoder().encode("base\n"));
    const setup = await shell.exec("git init && git add file && git -c user.name=Test -c user.email=test@example.invalid commit -m base && git worktree add /wt");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const removed = await shell.exec("git worktree remove /wt && git worktree list");
    assert.equal(removed.exitCode, 0, removed.stderr);
    assert.ok(!removed.stdout.includes("/wt"), removed.stdout);
    await assert.rejects(statFusePath(fs, "/wt"), { code: "ENOENT" });
    await assert.rejects(statFusePath(fs, "/repo/.git/worktrees/wt"), { code: "ENOENT" });
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
