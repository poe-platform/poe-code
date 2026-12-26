import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled git redirects complete ref contents and hexadecimal bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const setup = await shell.exec("git init -b main && git config user.name Audit && git config user.email audit@example.invalid && git commit --allow-empty -q -m initial && git tag -a v1 -m 'Version one\n\nDetails line one\nDetails line two'");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const tag = await readFuseFile(fs, "/repo/.git/refs/tags/v1");
    const result = await shell.exec("git for-each-ref refs/tags/v1 --format='%(contents)%00%ff' > contents");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/repo/contents")),
      Buffer.concat([Buffer.from("Version one\n\nDetails line one\nDetails line two\n"), Buffer.from([0, 255, 10])]));
    const subject = await shell.exec("git for-each-ref refs/tags/v1 --format='%(contents:subject)'");
    assert.deepEqual([subject.exitCode, subject.stdout, subject.stderr], [0, "Version one\n", ""]);
    assert.deepEqual(await readFuseFile(fs, "/repo/.git/refs/tags/v1"), tag);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
