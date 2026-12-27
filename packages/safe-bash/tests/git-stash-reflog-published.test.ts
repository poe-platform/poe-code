import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled Git keeps stash selectors and append-order reflogs coherent", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    await writeFuseFile(fs, "/repo/a", new TextEncoder().encode("base\n"));
    const setup = await shell.exec("git init -b main && git add a && git commit -q -m base");
    assert.equal(setup.exitCode, 0, setup.stderr);
    for (const message of ["first", "second"]) {
      await writeFuseFile(fs, "/repo/a", new TextEncoder().encode(`${message}\n`));
      const saved = await shell.exec(`git stash push -q -m ${message}`);
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""]);
    }
    const read = async (path: string) => new TextDecoder().decode(await readFuseFile(fs, `/repo/${path}`));
    const log = (await read(".git/logs/refs/stash")).trimEnd().split("\n");
    assert.equal(log.length, 2);
    assert.ok(log[0]);
    assert.ok(log[1]);
    assert.equal(log[0].split("\t")[1], "On main: first");
    assert.equal(log[1].split("\t")[1], "On main: second");
    assert.equal(log[1].split(" ")[0], log[0].split(" ")[1]);
    const selected = await shell.exec('git show "$(git rev-parse \'stash@{0}\'):a"');
    assert.deepEqual([selected.exitCode, selected.stdout, selected.stderr], [0, "second\n", ""]);
    const filtered = await shell.exec("git stash list --author=Nobody --format=%gd");
    assert.deepEqual([filtered.exitCode, filtered.stdout, filtered.stderr], [0, "", ""]);
    const restored = await shell.exec("git stash drop -q 'stash@{1}' && git stash pop -q");
    assert.deepEqual([restored.exitCode, restored.stdout, restored.stderr], [0, "", ""]);
    assert.equal(await read("a"), "second\n");
    const list = await shell.exec("git stash list");
    assert.deepEqual([list.exitCode, list.stdout, list.stderr], [0, "", ""]);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
