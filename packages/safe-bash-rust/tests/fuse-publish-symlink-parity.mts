import { linkFusePath, mkdirFusePath, readFuseFile, readlinkFusePath, renameFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "../../safe-fs/src/runtime-core.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
const encode = (value: string) => new TextEncoder().encode(value);

for (const row of readFileSync(new URL("./fixtures/fuse-publish-symlink.tsv", import.meta.url), "utf8").trim().split("\n")) {
  test(`shared symlink publication: ${row}`, async () => {
    const [kind, expectation, outcome] = row.split("\t");
    const memory = createMemoryFuseFileSystem(), fs = memory;
    if (kind === "file") await writeFuseFile(memory, "/entry", encode("original"));
    else if (kind === "symlink") await symlinkFusePath(memory, "original", "/entry");
    else if (kind === "directory") await mkdirFusePath(memory, "/entry");
    try {
      const original = kind === "absent" ? undefined : await fs.lookup(fs.root, encode("entry"));
      const expected = expectation === "absent" ? null : original!.attr.revision!;
      if (expectation === "stale") await writeFuseFile(memory, "/entry", encode("foreign"));
      const before = original && await fs.getattr(original.ino);
      const publishing = fs.publishSymlink!(fs.root, encode("entry"), encode("target"), { expected });
      if (outcome === "OK") {
        const published = await publishing;
        assert.deepEqual(await fs.readlink(published.ino), encode("target"));
        if (original) {
          assert.notEqual(published.ino, original.ino);
          assert.equal((await fs.getattr(original.ino)).nlink, 0n);
        }
      } else {
        await assert.rejects(publishing, { code: outcome });
        assert.deepEqual(await fs.getattr(original!.ino), before);
      }
    } finally { await fs.destroy(); }
  });
}

test("symlink publication preserves old handles, aliases and retained parents", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  await mkdirFusePath(memory, "/parent"); await writeFuseFile(memory, "/parent/file", encode("original"));
  await linkFusePath(memory, "/parent/file", "/alias");
  try {
    const parent = await fs.lookup(fs.root, encode("parent"));
    const file = await fs.lookup(parent.ino, encode("file"));
    const fh = await fs.open(file.ino, { access: "readwrite" });
    await renameFusePath(memory, "/parent", "/moved"); await mkdirFusePath(memory, "/parent");
    const published = await fs.publishSymlink!(parent.ino, encode("file"), encode("missing"), {
      expected: file.attr.revision!, mode: 0o700, atimeNs: -123000000n, mtimeNs: 456000000n,
    });
    assert.equal(await readlinkFusePath(memory, "/moved/file"), "missing");
    await assert.rejects(statFusePath(memory, "/parent/file", { followFinal: false }), { code: "ENOENT" });
    assert.deepEqual(await fs.read(file.ino, fh, 0n, 20), encode("original"));
    assert.deepEqual(await readFuseFile(memory, "/alias"), encode("original"));
    assert.equal((await fs.getattr(file.ino)).nlink, 1n);
    assert.deepEqual([published.attr.mode, published.attr.atimeNs, published.attr.mtimeNs], [0o120700, -123000000n, 456000000n]);
  } finally { await fs.destroy(); }
});

test("symlink publication validation and unsupported flags have no effect", async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  await writeFuseFile(memory, "/entry", encode("original"));
  try {
    const entry = await fs.lookup(fs.root, encode("entry"));
    for (const options of [{ mode: 0o10000 }, { maxBytes: 2 }, { ownCleanup: true }]) {
      await assert.rejects(fs.publishSymlink!(fs.root, encode("entry"), encode("target"), { expected: entry.attr.revision!, ...options }));
      assert.deepEqual(await readFuseFile(memory, "/entry"), encode("original"));
    }
    for (const target of [new Uint8Array(), encode("invalid\0target"), Uint8Array.of(255)]) {
      await assert.rejects(fs.publishSymlink!(fs.root, encode("entry"), target, { expected: entry.attr.revision! }));
      assert.deepEqual(await readFuseFile(memory, "/entry"), encode("original"));
    }
  } finally { await fs.destroy(); }
});

test("TypeScript memory symlink publication preserves exact nanosecond timestamps", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/entry", encode("original"));
    const entry = await fs.lookup(fs.root, encode("entry"));
    const atimeNs = 1796770000000000001n;
    const published = await fs.publishSymlink!(fs.root, encode("entry"), encode("target"), { expected: entry.attr.revision!, atimeNs });
    assert.equal(published.attr.atimeNs, atimeNs);
    assert.equal((await fs.getattr(published.ino)).atimeNs, atimeNs);
    assert.equal(await readlinkFusePath(fs, "/entry"), "target");
  } finally { await fs.destroy(); }
});
