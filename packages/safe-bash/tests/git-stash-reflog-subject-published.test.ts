import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled Git renders the stash reflog subject separately from the commit subject", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    await writeFuseFile(fs, "/repo/a", new TextEncoder().encode("base\n"));
    const setup = await shell.exec("git init -b main && git add a && git commit -q -m base");
    assert.equal(setup.exitCode, 0, setup.stderr);
    await writeFuseFile(fs, "/repo/a", new TextEncoder().encode("saved\n"));
    const saved = await shell.exec("git stash push -q -m 'fifth beta'");
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    const path = "/repo/.git/logs/refs/stash";
    const log = new TextDecoder().decode(await readFuseFile(fs, path));
    await writeFuseFile(fs, path, new TextEncoder().encode(`${log.slice(0, log.indexOf("\t"))}\tAction note café\n`));

    const result = await shell.exec("git stash list '--format=%gd|%gs|%s'");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "stash@{0}|Action note café|On main: fifth beta\n", ""]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
