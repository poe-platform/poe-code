import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { FsError, readFuseFile, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { direct, fixture } from "./helpers.js";

test("published tar honors environment defaults and lists GNU archives in the shell timezone", async () => {
  const { fs, shell } = await fixture();
  try {
    await writeFuseFile(fs, "/work/meeting notes.txt", Buffer.from("notes\n"));
    const created = await shell.exec("TAR_OPTIONS='--mtime=@1577934245 --owner=alice:123 --group=staff:456 --mode=644' tar cf archive.tar 'meeting notes.txt'");
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(created.stdout, "");
    assert.equal(created.stderr, "");
    const bytes = Buffer.from(await readFuseFile(fs, "/work/archive.tar"));
    assert.equal(bytes.length, 10240);
    assert.equal(bytes.subarray(257, 265).toString(), "ustar  \0");
    const listed = await shell.exec("TZ=America/New_York tar tvf archive.tar --quoting-style=shell-always");
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.equal(listed.stderr, "");
    assert.equal(listed.stdout, "-rw-r--r-- 'alice'/'staff'   6 2020-01-01 22:04 'meeting notes.txt'\n");
    const extracted = await shell.exec("tar xOf archive.tar 'meeting notes.txt'");
    assert.equal(extracted.exitCode, 0, extracted.stderr);
    assert.equal(extracted.stdout, "notes\n");
  } finally { await shell.dispose(); }
});

test("published tar ignores source read errors while preserving subsequent archive members", async () => {
  const fs = createMemoryFuseFileSystem();
  const setup = await fixture({}, fs);
  try {
    await writeFuseFile(fs, "/work/bad", Buffer.from("bad"));
    await writeFuseFile(fs, "/work/good", Buffer.from("good"));
    const bad = await resolveFusePath(fs, "/work/bad");
    try {
      const view = { ...fs, async read(...args: Parameters<typeof fs.read>) {
        if (args[0] === bad.ino) throw new FsError("EIO");
        return fs.read(...args);
      } };
      const created = await direct(["cf", "archive.tar", "--ignore-failed-read", "bad", "good"], view);
      assert.equal(created.exitCode, 0, created.stderr);
      assert.equal(created.stdout, "");
      assert.match(created.stderr, /Warning:/);
      const extracted = await setup.shell.exec("tar xOf archive.tar good");
      assert.equal(extracted.exitCode, 0, extracted.stderr);
      assert.equal(extracted.stdout, "good");
    } finally { await bad.forget(); }
  } finally { await setup.shell.dispose(); }
});
