import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { MemoryStore } from "../src/fs/memory/store.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/fuse.js";
import { openFuseFile, readFuseDirectory, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);

for (const count of [256, 1024]) for (const nested of [false, true]) {
  test(`quota creates ${count} empty files in ${nested ? "a child directory" : "root"} without quadratic namespace visits`, async () => {
    const store = new MemoryStore(), raw = store.createFuseFileSystem();
    if (nested) await mkdirFusePath(raw, "/dir");
    const directory = nested ? store["root"].entries.get("dir")! : store["root"];
    assert.ok(directory.type === "directory");
    const entries = directory.entries, original = entries.entries;
    let visits = 0;
    const traversal = vi.spyOn(entries, "entries").mockImplementation(function* () {
      for (const pair of original.call(entries)) { visits++; yield pair; }
      return undefined;
    });
    const quota = createQuotaFuseFileSystem(raw, { maxBytes: 0 });
    const parent = nested ? (await quota.lookup(quota.root, bytes("dir"))).ino : quota.root;
    try {
      for (let index = 0; index < count; index++) {
        const file = await quota.create!(parent, bytes(`f${index}`), { flag: "wx", access: "readwrite" });
        assert.equal(file.attr.size, 0n);
        await quota.release(file.ino, file.fh);
        await quota.forget(file.ino, 1);
      }
      assert.ok(visits <= 8 * count, `${count} empty creates rescanned ${visits} existing entries`);
      assert.equal((await readFuseDirectory(quota, nested ? "/dir" : "/")).length, count);
      const file = await openFuseFile(quota, `${nested ? "/dir" : ""}/f0`, { flag: "r", access: "readwrite" });
      try {
        await assert.rejects(quota.write!(file.ino, file.fh, 0n, Uint8Array.of(1)), { code: "ENOSPC" });
        assert.equal((await quota.getattr(file.ino, file.fh)).size, 0n);
      } finally { await file.release(); }
    } finally {
      traversal.mockRestore();
      if (nested) await quota.forget(parent, 1);
      await quota.destroy(); await raw.destroy();
    }
  });
}

test("cached empty creation still refuses externally over-quota bytes and hardlinks", async () => {
  const store = new MemoryStore(), raw = store.createFuseFileSystem(), peer = store.createFuseFileSystem();
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 3 });
  try {
    await writeFuseFile(quota, "/empty", new Uint8Array());
    await writeFuseFile(peer, "/external", Uint8Array.of(1, 2));
    const external = await peer.lookup(peer.root, bytes("external"));
    try {
      const alias = await peer.link!(external.ino, peer.root, bytes("alias"));
      await peer.forget(alias.ino, 1);
      await assert.rejects(writeFuseFile(quota, "/refused", new Uint8Array()), { code: "ENOSPC" });
      await assert.rejects(raw.lookup(raw.root, bytes("refused")), { code: "ENOENT" });
      await removeFusePath(peer, "/alias");
      await writeFuseFile(quota, "/accepted", new Uint8Array());
    } finally { await peer.forget(external.ino, 1); }
  } finally { await quota.destroy(); await peer.destroy(); await raw.destroy(); }
});

test("incremental creation rechecks the namespace scan bound before every admission", async () => {
  const raw = new MemoryStore().createFuseFileSystem();
  const quota = createQuotaFuseFileSystem(raw, { maxBytes: 0, maxScanEntries: 2 });
  try {
    // The bound limits the census before creation, rather than the namespace.
    for (let index = 0; index < 3; index++) {
      const file = await quota.create!(quota.root, bytes(`f${index}`), { flag: "wx", access: "readwrite" });
      await quota.release(file.ino, file.fh);
      await quota.forget(file.ino, 1);
    }
    await assert.rejects(quota.create!(quota.root, bytes("refused"), { flag: "wx", access: "readwrite" }), { code: "EFBIG" });
    assert.equal((await readFuseDirectory(raw, "/")).length, 3);
  } finally { await quota.destroy(); await raw.destroy(); }
});

test("incremental creation preserves generic scan charges at directory page boundaries and deleted slots", async () => {
  const charges = async (decorated: boolean) => {
    const raw = new MemoryStore().createFuseFileSystem();
    if (decorated) { const readdir = raw.readdir; raw.readdir = (...args) => readdir(...args); }
    let calls = 0;
    const scope = scopeFuseFileSystem(raw, () => { calls++; }, new AbortController().signal);
    const quota = createQuotaFuseFileSystem(scope, { maxBytes: 8 });
    const counts: number[] = [];
    try {
      for (let index = 0; index < 258; index++) {
        calls = 0;
        await writeFuseFile(quota, `/f${index}`, new Uint8Array());
        counts.push(calls);
      }
      await removeFusePath(raw, "/f257");
      await removeFusePath(raw, "/f256");
      for (let index = 0; index < 3; index++) {
        calls = 0;
        await writeFuseFile(quota, `/new${index}`, new Uint8Array());
        counts.push(calls);
      }
      return counts;
    } finally { await quota.destroy(); await scope.destroy(); await raw.destroy(); }
  };
  assert.deepEqual(await charges(false), await charges(true));
});
