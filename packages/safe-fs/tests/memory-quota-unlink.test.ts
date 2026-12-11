import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { linkFusePath, mkdirFusePath, removeFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { MemoryStore } from "../src/fs/memory/store.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { openFuseFile, readFuseDirectory, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const count of [0, 256, 1024]) for (const nested of [false, true]) {
  test(`quota temporary-file churn does not rescan ${count} siblings in ${nested ? "a child directory" : "root"}`, async () => {
    const store = new MemoryStore(), raw = store.createFuseFileSystem();
    const path = nested ? "/dir" : "";
    if (nested) await mkdirFusePath(raw, path);
    for (let index = 0; index < count; index++) await writeFuseFile(raw, `${path}/f${index}`, Uint8Array.of(1));
    const quota = createQuotaFuseFileSystem(raw, { maxBytes: count });
    await writeFuseFile(quota, `${path}/warm`, new Uint8Array());
    const directory = nested ? store["root"].entries.get("dir")! : store["root"];
    assert.ok(directory.type === "directory");
    const entries = directory.entries, original = entries.entries;
    let visits = 0, scans = 0;
    const traversal = vi.spyOn(entries, "entries").mockImplementation(function* () {
      scans++;
      for (const pair of original.call(entries)) { visits++; yield pair; }
      return undefined;
    });
    try {
      for (let index = 0; index < 64; index++) {
        await removeFusePath(quota, `${path}/warm`);
        await writeFuseFile(quota, `${path}/warm`, new Uint8Array());
      }
      assert.equal((await readFuseDirectory(quota, path || "/")).length, count + 1);
      if (count) assert.deepEqual(await readFuseFile(quota, `${path}/f0`), Uint8Array.of(1));
      await assert.rejects(writeFuseFile(quota, `${path}/warm`, Uint8Array.of(2), { flag: "a" }), { code: "ENOSPC" });
      assert.equal((await readFuseFile(quota, `${path}/warm`)).length, 0);
      assert.equal(visits, 0, `64 lifetimes rescanned ${visits} siblings`);
      assert.equal(scans, 0, `64 lifetimes rebuilt the census ${scans} times`);
    } finally { traversal.mockRestore(); await quota.destroy(); await raw.destroy(); }
  });
}

for (const symlink of [false, true]) test(`leaf unlink preserves per-name charges and retained ${symlink ? "symlinks" : "files"} across memory views`, async () => {
  const store = new MemoryStore(), raw = store.createFuseFileSystem(), peer = store.createFuseFileSystem();
  if (symlink) await symlinkFusePath(raw, "π", "/file");
  else await writeFuseFile(raw, "/file", Uint8Array.of(1, 2));
  await linkFusePath(raw, "/file", "/alias");
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 4 });
  const retained = await quota.lookup(quota.root, new TextEncoder().encode("file"));
  let forgotten = false;
  try {
    await writeFuseFile(quota, "/warm", new Uint8Array());
    await removeFusePath(peer, "/alias");
    await writeFuseFile(quota, "/warm", Uint8Array.of(3, 4));
    await assert.rejects(writeFuseFile(quota, "/warm", Uint8Array.of(5), { flag: "a" }), { code: "ENOSPC" });
    await removeFusePath(peer, "/file");
    await assert.rejects(writeFuseFile(quota, "/warm", Uint8Array.of(5), { flag: "a" }), { code: "ENOSPC" });
    await quota.forget(retained.ino, 1); forgotten = true;
    await writeFuseFile(quota, "/warm", Uint8Array.of(5, 6), { flag: "a" });
    await assert.rejects(writeFuseFile(quota, "/warm", Uint8Array.of(7), { flag: "a" }), { code: "ENOSPC" });
    assert.deepEqual(await readFuseFile(quota, "/warm"), Uint8Array.of(3, 4, 5, 6));
  } finally {
    if (!forgotten) await quota.forget(retained.ino, 1);
    await quota.destroy(); await peer.destroy(); await raw.destroy();
  }
});

test("incremental unlink preserves generic scan charges across page boundaries, compaction and the last name", async () => {
  const charges = async (decorated: boolean) => {
    const raw = new MemoryStore().createFuseFileSystem();
    for (let index = 0; index < 258; index++) await writeFuseFile(raw, `/f${index}`, new Uint8Array());
    if (decorated) { const readdir = raw.readdir; raw.readdir = (...args) => readdir(...args); }
    let calls = 0;
    const scope = scopeFuseFileSystem(raw, () => { calls++; }, new AbortController().signal);
    const quota = createQuotaFuseFileSystem(scope, { maxBytes: 1 });
    const file = await openFuseFile(quota, "/f0", { flag: "r", access: "readwrite" });
    const first = await openFuseFile(quota, "/f257", { flag: "r" });
    const second = await openFuseFile(quota, "/f256", { flag: "r" });
    const counts: number[] = [];
    try {
      await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(1));
      // Tail deletions leave an empty EOF page at 256 names; later deletions
      // compact the cookie slots and finally retain only the unlinked handle.
      for (let index = 257; index >= 0; index--) {
        await removeFusePath(raw, `/f${index}`);
        if (index === 128) { await first.release(); await second.release(); }
        calls = 0;
        await quota.write!(file.ino, file.fh, 0n, Uint8Array.of(2));
        counts.push(calls);
      }
      return counts;
    } finally { await first.release(); await second.release(); await file.release(); await quota.destroy(); await scope.destroy(); await raw.destroy(); }
  };
  assert.deepEqual(await charges(false), await charges(true));
});

test("leaf unlink updates the cached namespace scan bound", async () => {
  const raw = new MemoryStore().createFuseFileSystem();
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 0, maxScanEntries: 2 });
  try {
    for (const name of ["a", "b", "c"]) {
      const file = await openFuseFile(quota, `/${name}`, { flag: "wx" });
      await file.release();
    }
    await assert.rejects(openFuseFile(quota, "/d", { flag: "wx" }), { code: "EFBIG" });
    await removeFusePath(raw, "/b");
    const file = await openFuseFile(quota, "/d", { flag: "wx" });
    await file.release();
    await assert.rejects(openFuseFile(quota, "/e", { flag: "wx" }), { code: "EFBIG" });
    assert.equal((await readFuseDirectory(raw, "/")).length, 3);
  } finally { await quota.destroy(); await raw.destroy(); }
});
