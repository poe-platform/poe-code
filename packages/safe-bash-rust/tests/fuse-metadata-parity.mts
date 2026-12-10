import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "../../safe-fs/src/runtime-core.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";

const encode = (value: string) => new TextEncoder().encode(value);
for (const row of readFileSync(new URL("./fixtures/fuse-metadata.tsv", import.meta.url), "utf8").trim().split("\n")) {
  test(`shared metadata: ${row}`, async () => {
    const [kind, field, value, expected] = row.split("\t");
    const memory = createMemoryFuseFileSystem();
    if (kind === "file") await writeFuseFile(memory, "/entry", encode("abc"));
    else if (kind === "directory") await mkdirFusePath(memory, "/entry");
    else await symlinkFusePath(memory, "target", "/entry");
    const fs = memory;
    try {
      const entry = await fs.lookup(fs.root, encode("entry"));
      const changes = { [field!]: field === "mode" || field === "uid" ? Number(value) : BigInt(value!) };
      if (expected !== "OK" && field !== "size") changes.size = 1n;
      if (expected !== "OK") {
        await assert.rejects(fs.setattr!(entry.ino, changes), { code: expected });
        assert.deepEqual(await fs.getattr(entry.ino), entry.attr);
        if (kind === "file") assert.deepEqual(await readFuseFile(memory, "/entry"), encode("abc"));
      } else {
        const stat = await fs.setattr!(entry.ino, changes);
        assert.equal(field === "mode" ? stat.mode! & 0o7777 : stat[field! as keyof typeof stat], changes[field!]);
      }
    } finally { await fs.destroy(); }
  });
}

test("TypeScript memory preserves exact nanosecond timestamps with resizing", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/entry", encode("abc"));
    const entry = await fs.lookup(fs.root, encode("entry"));
    const atimeNs = 1796770000000000001n;
    const stat = await fs.setattr!(entry.ino, { atimeNs, size: 1n });
    assert.equal(stat.atimeNs, atimeNs);
    assert.equal((await fs.getattr(entry.ino)).atimeNs, atimeNs);
    assert.deepEqual(await readFuseFile(fs, "/entry"), encode("a"));
  } finally { await fs.destroy(); }
});

for (const releaseFirst of [false, true]) {
  test(`anonymous allocation retires after both references: release first=${releaseFirst}`, async () => {
    const memory = createMemoryFuseFileSystem({ maxMetadataUnits: 4, maxRetainedBytes: 3 });
    const fs = memory;
    try {
      // Root and directory handle use two units; the inode and file handle use two.
      const directory = await fs.opendir(fs.root);
      const file = await fs.createAnonymous!(fs.root, 0o600);
      assert.equal(file.attr.nlink, 0n);
      await fs.write!(file.ino, file.fh, 0n, encode("abc"));
      assert.deepEqual((await fs.readdir(fs.root, directory, 0n, 20)).entries, []);
      await assert.rejects(fs.createAnonymous!(fs.root, 0o600), { code: "ENOSPC" });
      if (releaseFirst) await fs.release(file.ino, file.fh);
      else await fs.forget(file.ino, 1);
      await assert.rejects(fs.createAnonymous!(fs.root, 0o600), { code: "ENOSPC" });
      if (releaseFirst) await fs.forget(file.ino, 1);
      else await fs.release(file.ino, file.fh);
      const next = await fs.createAnonymous!(fs.root, 0o600);
      await fs.write!(next.ino, next.fh, 0n, encode("abc"));
    } finally { await fs.destroy(); }
  });
}

test("anonymous first link publishes, subsequent unlink cannot resurrect", async () => {
  const memory = createMemoryFuseFileSystem();
  const fs = memory;
  try {
    const file = await fs.createAnonymous!(fs.root, 0o600);
    await fs.write!(file.ino, file.fh, 0n, encode("private"));
    const linked = await fs.link!(file.ino, fs.root, encode("published"));
    assert.equal(linked.ino, file.ino);
    assert.equal(linked.attr.nlink, 1n);
    assert.deepEqual(await readFuseFile(memory, "/published"), encode("private"));
    await fs.unlink!(fs.root, encode("published"));
    await assert.rejects(fs.link!(file.ino, fs.root, encode("resurrect")), { code: "ENOENT" });
    await fs.forget(file.ino, 2);
    await fs.flush!(file.ino, file.fh);
    await fs.fsync!(file.ino, file.fh, true);
    assert.deepEqual(await fs.read(file.ino, file.fh, 0n, 20), encode("private"));
    await fs.release(file.ino, file.fh);
    await assert.rejects(fs.fsync!(file.ino, file.fh, false), { code: "EBADF" });
  } finally { await fs.destroy(); }
});
