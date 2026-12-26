import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell, gitCommands } from "../src/index.js";

test("bundled Git pretty presets compose with shell redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/repo");
  const shell = new Shell({ fs, cwd: "/repo" }).use(gitCommands());
  try {
    const tree = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
    const identity = "Audit User <audit@example.invalid>";
    const headers = `tree ${tree}\nauthor ${identity} 946684801 +0000\ncommitter ${identity} 946684801 +0000`;
    await writeFuseFile(fs, "/repo/object", new TextEncoder().encode(`${headers}\n\nsubject\n`));
    const setup = await shell.exec("git init -b main");
    assert.equal(setup.exitCode, 0, setup.stderr);
    const hashed = await shell.exec("git hash-object -w -t commit object");
    assert.equal(hashed.exitCode, 0, hashed.stderr);
    await writeFuseFile(fs, "/repo/.git/refs/heads/main", new TextEncoder().encode(hashed.stdout));
    const head = await readFuseFile(fs, "/repo/.git/refs/heads/main");
    const oid = new TextDecoder().decode(head).trim();
    const result = await shell.exec("git log -1 --format=raw > raw && git show --no-patch --format=fuller > fuller");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/raw")), `commit ${oid}\n${headers}\n\n    subject\n`);
    const date = "Sat Jan 1 00:00:01 2000 +0000";
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/repo/fuller")), `commit ${oid}\nAuthor:     ${identity}\nAuthorDate: ${date}\nCommit:     ${identity}\nCommitDate: ${date}\n\n    subject\n`);
    assert.deepEqual(await readFuseFile(fs, "/repo/.git/refs/heads/main"), head);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
