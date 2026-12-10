import assert from "node:assert/strict";
import { onTestFinished, test, vi } from "vitest";
import { MemoryStore } from "../src/fs/memory/store.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, removeFusePath, renameFusePath, rmdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { resolveFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const type of ["file", "directory"] as const) {
  test(`creating nested ${type} entries maintains nlink without repeatedly scanning siblings`, async () => {
    const store = new MemoryStore();
    const fs = store.createFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await mkdirFusePath(fs, "/dir");
    const directory = store["root"].entries.get("dir")!;
    assert.equal(directory.type, "directory");
    const entries = directory.entries;
    const original = entries.forEach;
    let visits = 0;
    const traversal = vi.spyOn(entries, "forEach").mockImplementation((callback, thisArg) => {
      original.call(entries, (value, key, map) => {
        visits++;
        callback.call(thisArg, value, key, map);
      });
    });
    try {
      for (let index = 0; index < 1000; index++) {
        if (type === "file") await writeFuseFile(fs, `/dir/entry${index}`, Uint8Array.of(1));
        else await mkdirFusePath(fs, `/dir/entry${index}`);
      }
      assert.ok(visits <= 1000, `${visits} sibling visits for 1000 ${type} creations`);
      assert.equal((await statFusePath(fs, "/dir")).nlink, type === "file" ? 2n : 1002n);
    } finally { traversal.mockRestore(); }
  });
}

test("directory link counts follow moves, replacement, failed mutations and retained removal", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/a/child/grandchild", { recursive: true });
  await mkdirFusePath(fs, "/b/empty", { recursive: true });
  const child = await resolveFusePath(fs, "/a/child");
  const replaced = await resolveFusePath(fs, "/b/empty");
  assert.equal((await fs.getattr(fs.root)).nlink, 4n);
  assert.equal((await statFusePath(fs, "/a")).nlink, 3n);
  assert.equal((await fs.getattr(child.ino)).nlink, 3n);

  await renameFusePath(fs, "/a/child", "/a/renamed");
  assert.equal((await statFusePath(fs, "/a")).nlink, 3n);
  await renameFusePath(fs, "/a/renamed", "/b/moved");
  assert.equal((await statFusePath(fs, "/a")).nlink, 2n);
  assert.equal((await statFusePath(fs, "/b")).nlink, 4n);
  await assert.rejects(renameFusePath(fs, "/b/empty", "/b/moved"), { code: "ENOTEMPTY" });
  await assert.rejects(rmdirFusePath(fs, "/b/moved"), { code: "ENOTEMPTY" });
  assert.equal((await statFusePath(fs, "/b")).nlink, 4n);

  await renameFusePath(fs, "/b/moved", "/b/empty");
  assert.equal((await statFusePath(fs, "/b")).nlink, 3n);
  assert.equal((await fs.getattr(replaced.ino)).nlink, 0n);
  assert.equal((await fs.getattr(child.ino)).nlink, 3n);
  await renameFusePath(fs, "/b/empty", "/b/empty");
  assert.equal((await statFusePath(fs, "/b")).nlink, 3n);

  await mkdirFusePath(fs, "/a/target");
  await renameFusePath(fs, "/b/empty", "/a/target");
  assert.equal((await statFusePath(fs, "/a")).nlink, 3n);
  assert.equal((await statFusePath(fs, "/b")).nlink, 2n);
  await rmdirFusePath(fs, "/a/target/grandchild");
  assert.equal((await fs.getattr(child.ino)).nlink, 2n);
  await rmdirFusePath(fs, "/a/target");
  assert.equal((await statFusePath(fs, "/a")).nlink, 2n);
  assert.equal((await fs.getattr(child.ino)).nlink, 0n);
  await child.forget();
  await replaced.forget();
});

test("recursive removal and directory reuse reset link counts", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (let round = 0; round < 3; round++) {
    await mkdirFusePath(fs, "/tree/branch/leaf", { recursive: true });
    const branch = await resolveFusePath(fs, "/tree/branch");
    assert.equal((await fs.getattr(branch.ino)).nlink, 3n);
    await removeFusePath(fs, "/tree", { recursive: true });
    assert.equal((await fs.getattr(branch.ino)).nlink, 0n);
    assert.equal((await fs.getattr(fs.root)).nlink, 2n);
    await branch.forget();
    await mkdirFusePath(fs, "/reused");
    assert.equal((await statFusePath(fs, "/reused")).nlink, 2n);
    await rmdirFusePath(fs, "/reused");
  }
});

test("ordinary entry mutations preserve nlink while invalidating directory streams", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await mkdirFusePath(fs, "/dir/child", { recursive: true });
  const directory = await resolveFusePath(fs, "/dir");
  for (const mutate of [
    () => writeFuseFile(fs, "/dir/file", Uint8Array.of(1)),
    () => renameFusePath(fs, "/dir/file", "/dir/renamed"),
    () => removeFusePath(fs, "/dir/renamed"),
    () => symlinkFusePath(fs, "/dir/child", "/dir/link"),
    () => removeFusePath(fs, "/dir/link"),
  ]) {
    const handle = await fs.opendir(directory.ino);
    await mutate();
    assert.equal((await fs.getattr(directory.ino)).nlink, 3n);
    await assert.rejects(fs.readdir(directory.ino, handle, 0n, 10), { code: "EAGAIN" });
    await fs.releasedir(directory.ino, handle);
  }
  await directory.forget();
});
