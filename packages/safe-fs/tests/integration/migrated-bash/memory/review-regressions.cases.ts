import { mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory, statFusePath, removeFusePath, renameFusePath, symlinkFusePath, readlinkFusePath, realpathFusePath } from '../../../../src/runtime-core.js';
import assert from "node:assert/strict";
import test from "node:test";
import { isFsError } from "../../../../src/contracts/errors.js";
import type { ErrnoCode } from "../../../../src/contracts/errors.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

const bytes = (value: string): Uint8Array => new TextEncoder().encode(value);
const text = (value: Uint8Array): string => new TextDecoder().decode(value);

async function rejects(action: Promise<unknown>, code: ErrnoCode): Promise<void> {
  await assert.rejects(action, (error: unknown) => isFsError(error, code));
}

async function fixture(): Promise<ReturnType<typeof createMemoryFuseFileSystem>> {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/dir/child", { recursive: true });
  await writeFuseFile(filesystem, "/dir/child/sentinel", bytes("preserved"));
  return filesystem;
}

async function assertPreserved(filesystem: ReturnType<typeof createMemoryFuseFileSystem>): Promise<void> {
  assert.equal(text(await readFuseFile(filesystem, "/dir/child/sentinel")), "preserved");
  assert.deepEqual((await readFuseDirectory(filesystem, "/")).map(entry => ({ name: text(entry.name), type: entry.type })), [{ name: "dir", type: "directory" }]);
  assert.deepEqual((await readFuseDirectory(filesystem, "/dir")).map(entry => ({ name: text(entry.name), type: entry.type })), [{ name: "child", type: "directory" }]);
}

for (const path of ["/dir/.", "/dir/./", "/dir//.//", "/dir/child/..", "/dir/child/..//"]) {
  test(`review: recursive rm of terminal dot component ${path} rejects EINVAL and preserves the tree`, async () => {
    const filesystem = await fixture();
    const before = await statFusePath(filesystem, "/dir");
    await rejects(removeFusePath(filesystem, path, { recursive: true }), "EINVAL");
    await rejects(removeFusePath(filesystem, path, { recursive: true, force: true }), "EINVAL");
    assert.deepEqual(await statFusePath(filesystem, "/dir"), before);
    await assertPreserved(filesystem);
  });

  test(`review: rename from terminal dot component ${path} rejects EBUSY and preserves the tree`, async () => {
    const filesystem = await fixture();
    const before = await statFusePath(filesystem, "/dir");
    await assert.rejects(renameFusePath(filesystem, path, "/moved"), (error: unknown) => {
      assert.ok(isFsError(error, "EBUSY"));
      assert.equal(error.path, path);
      assert.equal(error.dest, "/moved");
      assert.equal(error.syscall, "rename");
      return true;
    });
    assert.deepEqual(await statFusePath(filesystem, "/dir"), before);
    await assertPreserved(filesystem);
  });

  test(`review: rename to terminal dot component ${path} rejects EBUSY and preserves both operands`, async () => {
    const filesystem = await fixture();
    await mkdirFusePath(filesystem, "/source");
    const before = await statFusePath(filesystem, "/dir");
    await rejects(renameFusePath(filesystem, "/source", path), "EBUSY");
    assert.deepEqual(await statFusePath(filesystem, "/dir"), before);
    assert.equal((await statFusePath(filesystem, "/source")).type, "directory");
    assert.equal(text(await readFuseFile(filesystem, "/dir/child/sentinel")), "preserved");
  });
}

test("review: exact directory rename to missing trailing-slash destination succeeds", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/directory");
  await writeFuseFile(filesystem, "/directory/sentinel", bytes("moved"));
  const before = await statFusePath(filesystem, "/directory");
  await renameFusePath(filesystem, "/directory", "/newdirectory/");
  await rejects(statFusePath(filesystem, "/directory"), "ENOENT");
  assert.equal((await statFusePath(filesystem, "/newdirectory")).ino, before.ino);
  assert.equal(text(await readFuseFile(filesystem, "/newdirectory/sentinel")), "moved");
});

test("review: regular file cannot be renamed to a missing trailing-slash destination", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("preserved"));
  const before = await statFusePath(filesystem, "/file");
  await rejects(renameFusePath(filesystem, "/file", "/newdirectory/"), "ENOTDIR");
  assert.deepEqual(await statFusePath(filesystem, "/file"), before);
  await rejects(statFusePath(filesystem, "/newdirectory"), "ENOENT");
  assert.equal(text(await readFuseFile(filesystem, "/file")), "preserved");
});

test("review: existing regular-file destination with trailing slash rejects without replacement", async () => {
  const filesystem = await fixture();
  await writeFuseFile(filesystem, "/file", bytes("preserved"));
  await writeFuseFile(filesystem, "/source-file", bytes("source"));
  await rejects(renameFusePath(filesystem, "/dir", "/file/"), "ENOTDIR");
  await rejects(renameFusePath(filesystem, "/source-file", "/file/"), "ENOTDIR");
  assert.equal(text(await readFuseFile(filesystem, "/file")), "preserved");
  assert.equal(text(await readFuseFile(filesystem, "/source-file")), "source");
  assert.equal(text(await readFuseFile(filesystem, "/dir/child/sentinel")), "preserved");
});

test("review: mixed symlink and parent traversal precedes trailing-directory rename validation", async () => {
  const filesystem = await fixture();
  await mkdirFusePath(filesystem, "/a/b", { recursive: true });
  await symlinkFusePath(filesystem, "/a/b", "/link");
  await renameFusePath(filesystem, "/dir", "/link/../newdirectory/");
  assert.equal(text(await readFuseFile(filesystem, "/a/newdirectory/child/sentinel")), "preserved");
  await rejects(statFusePath(filesystem, "/newdirectory"), "ENOENT");
  await rejects(statFusePath(filesystem, "/dir"), "ENOENT");
  assert.equal(await readlinkFusePath(filesystem, "/link"), "/a/b");
});

test("review: mixed symlink paths with terminal dot and dotdot cannot mutate resolved directories", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/a/b", { recursive: true });
  await writeFuseFile(filesystem, "/a/sentinel", bytes("preserved"));
  await symlinkFusePath(filesystem, "/a/b", "/link");
  for (const path of ["/link/.", "/link/..", "/link/../.", "/link/../b/..//"]) {
    await rejects(removeFusePath(filesystem, path, { recursive: true }), "EINVAL");
    await rejects(renameFusePath(filesystem, path, "/moved"), "EBUSY");
    assert.equal(text(await readFuseFile(filesystem, "/a/sentinel")), "preserved");
    assert.equal((await statFusePath(filesystem, "/a/b")).type, "directory");
    assert.equal(await readlinkFusePath(filesystem, "/link"), "/a/b");
    await rejects(statFusePath(filesystem, "/moved"), "ENOENT");
  }
});

test("review: terminal-dot validation does not erase missing or non-directory traversal errors", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/file", bytes("preserved"));
  for (const path of ["/file/.", "/file/..", "/file/./", "/file/../"]) {
    await rejects(removeFusePath(filesystem, path, { recursive: true }), "ENOTDIR");
    await rejects(renameFusePath(filesystem, path, "/moved"), "ENOTDIR");
  }
  for (const path of ["/absent/.", "/absent/..", "/absent/../file"]) {
    await rejects(removeFusePath(filesystem, path, { recursive: true }), "ENOENT");
    await rejects(renameFusePath(filesystem, path, "/moved"), "ENOENT");
  }
  assert.equal(text(await readFuseFile(filesystem, "/file")), "preserved");
});

test("review: operation paths and absolute or relative symlink targets preserve mixed components", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/a/b", { recursive: true });
  await mkdirFusePath(filesystem, "/relative");
  await writeFuseFile(filesystem, "/a/x", bytes("RIGHT"));
  await writeFuseFile(filesystem, "/x", bytes("WRONG"));
  await symlinkFusePath(filesystem, "/a/b", "/link");
  await symlinkFusePath(filesystem, "/link/../x", "/absolute-alias");
  await symlinkFusePath(filesystem, "../link/../x", "/relative/alias");
  for (const path of ["/link/../x", "/absolute-alias", "/relative/alias"]) {
    assert.equal(text(await readFuseFile(filesystem, path)), "RIGHT");
    assert.equal(await realpathFusePath(filesystem, path), "/a/x");
  }
  assert.equal(await readlinkFusePath(filesystem, "/absolute-alias"), "/link/../x");
  assert.equal(await readlinkFusePath(filesystem, "/relative/alias"), "../link/../x");
});

test("review: ordinary mixed-component mutations resolve their physical parent", async () => {
  const filesystem = createMemoryFuseFileSystem();
  await mkdirFusePath(filesystem, "/a/b", { recursive: true });
  await writeFuseFile(filesystem, "/a/x", bytes("RIGHT"));
  await writeFuseFile(filesystem, "/x", bytes("WRONG"));
  await symlinkFusePath(filesystem, "/a/b", "/link");
  await renameFusePath(filesystem, "/link/../x", "/link/../renamed");
  assert.equal(text(await readFuseFile(filesystem, "/a/renamed")), "RIGHT");
  assert.equal(text(await readFuseFile(filesystem, "/x")), "WRONG");
  await removeFusePath(filesystem, "/link/../renamed");
  await rejects(statFusePath(filesystem, "/a/renamed"), "ENOENT");
  assert.equal(text(await readFuseFile(filesystem, "/x")), "WRONG");
});
