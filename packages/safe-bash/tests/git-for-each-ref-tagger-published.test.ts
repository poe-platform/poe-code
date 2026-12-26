import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git preserves tagger identity and date through shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo", env: { GIT_COMMITTER_DATE: "946684801 +0530" } }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git config user.name 'Audit User' && git config user.email audit@example.invalid && git commit --allow-empty -q -m initial && git tag light && git tag -a v1 -m Release");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const tag = await readFuseFile(fs, "/repo/.git/refs/tags/v1");
    const result = await shell.exec("git for-each-ref --format='%(refname:short)|%(taggername)|%(taggeremail)|%(taggerdate:iso-strict)' refs/tags > tags");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/tags")), "light|||\nv1|Audit User|<audit@example.invalid>|2000-01-01T05:30:01+05:30\n");
    assert.deepEqual(await readFuseFile(fs, "/repo/.git/refs/tags/v1"), tag);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
