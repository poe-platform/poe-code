import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { MemoryStore } from "../src/fs/memory/store.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

for (const survivor of [0, 2048, 4095]) {
  test(`directory enumeration scales with live entries after retaining slot ${survivor}`, async () => {
    const count = 4096;
    const store = new MemoryStore();
    const fs = store.createFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const names = Array.from({ length: count }, (_, i) => encoder.encode(`f${i}`));
    for (const name of names) {
      const file = await fs.create!(fs.root, name, { flag: "wx" });
      await fs.release(file.ino, file.fh);
      await fs.forget(file.ino, 1);
    }

    const entries = store["root"].entries;
    const values = entries._vals;
    let reads = 0;
    entries._vals = new Proxy(values, {
      get(target, key, receiver) {
        if (typeof key === "string" && Number.isSafeInteger(Number(key))) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    try {
      for (let i = 0; i < count; i++) {
        if (i !== survivor) await fs.unlink!(fs.root, names[i]!);
      }
      assert.ok(reads <= 32 * count, `${reads} slot reads while deleting ${count - 1} entries`);
      for (let attempt = 0; attempt < 3; attempt++) {
        reads = 0;
        const handle = await fs.opendir(fs.root);
        try {
          const page = await fs.readdir(fs.root, handle, 0n, 128);
          assert.deepEqual(page.entries.map(entry => decoder.decode(entry.name)), [`f${survivor}`]);
          assert.equal(page.eof, true);
          assert.ok(reads <= 16, `${reads} slot reads to enumerate one live entry after deleting ${count - 1}`);
        } finally { await fs.releasedir(fs.root, handle); }
      }
    } finally { entries._vals = values; }
  });
}

test("deletion compaction preserves ordered cookies, lookups, accounting and directory reuse", async () => {
  const store = new MemoryStore();
  const fs = store.createFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const survivors = [3, 20, 63];
  for (let round = 0; round < 2; round++) {
    const parent = await fs.mkdir!(fs.root, encoder.encode("parent"), 0o755);
    for (let i = 0; i < 64; i++) {
      const name = encoder.encode(`f${i}`);
      if (i % 2 === 0) {
        const directory = await fs.mkdir!(parent.ino, name, 0o755);
        await fs.forget(directory.ino, 1);
      } else {
        const file = await fs.create!(parent.ino, name, { flag: "wx" });
        await fs.release(file.ino, file.fh);
        await fs.forget(file.ino, 1);
      }
    }
    const stale = await fs.opendir(parent.ino);
    const oldPage = await fs.readdir(parent.ino, stale, 0n, 1);
    for (let i = 0; i < 64; i++) {
      if (survivors.includes(i)) continue;
      const name = encoder.encode(`f${i}`);
      if (i % 2 === 0) await fs.rmdir!(parent.ino, name);
      else await fs.unlink!(parent.ino, name);
    }
    for (const offset of [0n, oldPage.entries[0]!.nextOffset]) {
      await assert.rejects(fs.readdir(parent.ino, stale, offset, 1), { code: "EAGAIN" });
    }
    await fs.releasedir(parent.ino, stale);
    assert.equal((await fs.getattr(parent.ino)).nlink, 3n);
    const handle = await fs.opendir(parent.ino);
    let offset = 0n;
    for (const i of survivors) {
      const page = await fs.readdir(parent.ino, handle, offset, 1);
      assert.deepEqual(page.entries.map(entry => decoder.decode(entry.name)), [`f${i}`]);
      assert.deepEqual(await fs.readdir(parent.ino, handle, offset, 1), page);
      offset = page.entries[0]!.nextOffset;
      const entry = await fs.lookup(parent.ino, encoder.encode(`f${i}`));
      assert.equal(entry.attr.type, i % 2 === 0 ? "directory" : "file");
      await fs.forget(entry.ino, 1);
    }
    assert.deepEqual(await fs.readdir(parent.ino, handle, offset, 1), { entries: [], eof: true });
    await fs.releasedir(parent.ino, handle);
    assert.equal(store["ledger"]["metadataUnits"], 9);
    assert.equal(store["ledger"]["retainedBytes"], 28);
    for (const i of survivors) {
      const name = encoder.encode(`f${i}`);
      if (i % 2 === 0) await fs.rmdir!(parent.ino, name);
      else await fs.unlink!(parent.ino, name);
    }
    assert.equal((await fs.getattr(parent.ino)).nlink, 2n);
    await fs.rmdir!(fs.root, encoder.encode("parent"));
    await fs.forget(parent.ino, 1);
    assert.equal(store["ledger"]["metadataUnits"], 1);
    assert.equal(store["ledger"]["retainedBytes"], 0);
  }
});
