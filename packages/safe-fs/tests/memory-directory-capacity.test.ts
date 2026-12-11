import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { MemoryStore } from "../src/fs/memory/store.js";

const encoder = new TextEncoder();

for (const removal of ["unlink", "recursive"] as const) {
  test(`${removal} releases large directory arrays before pooling and reuse`, async () => {
    const store = new MemoryStore();
    const fs = store.createFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const name = encoder.encode("large");
    const parent = await fs.mkdir!(fs.root, name, 0o755);
    const directory = store["root"].entries.get("large")!;
    assert.ok(directory.type === "directory");
    const entries = directory.entries;
    const names = Array.from({ length: 2048 }, (_, i) => encoder.encode(`f${i}`));
    for (const child of names) {
      const file = await fs.create!(parent.ino, child, { flag: "wx" });
      await fs.release(file.ino, file.fh);
      await fs.forget(file.ino, 1);
    }
    assert.ok(entries._keys.length >= names.length);
    const handle = await fs.opendir(parent.ino);
    const page = await fs.readdir(parent.ino, handle, 0n, 1);
    if (removal === "unlink") {
      for (const child of names) await fs.unlink!(parent.ino, child);
    } else {
      await removeFusePath(fs, "/large", { recursive: true });
    }
    assert.equal(entries.size, 0);
    assert.ok(entries._keys.length <= 64, `empty directory retains ${entries._keys.length} key slots`);
    assert.ok(entries._vals.length <= 64, `empty directory retains ${entries._vals.length} value slots`);
    await assert.rejects(fs.readdir(parent.ino, handle, page.entries[0]!.nextOffset, 1), { code: "EAGAIN" });
    await fs.releasedir(parent.ino, handle);
    if (removal === "unlink") await fs.rmdir!(fs.root, name);
    await fs.forget(parent.ino, 1);
    assert.equal(store["ledger"]["metadataUnits"], 1);
    assert.equal(store["ledger"]["retainedBytes"], 0);
    await fs.destroy();

    // A bounded store does not replenish the shared pool before taking its root.
    const nextStore = new MemoryStore({ maxRetainedBytes: 1024 });
    const next = nextStore.createFuseFileSystem();
    onTestFinished(() => next.destroy());
    assert.equal(nextStore["root"].entries, entries);
    assert.ok(entries._keys.length <= 64);
    assert.ok(entries._vals.length <= 64);
    const fresh = await next.opendir(next.root);
    assert.deepEqual(await next.readdir(next.root, fresh, 0n, 1), { entries: [], eof: true });
    await next.releasedir(next.root, fresh);
    const file = await next.create!(next.root, encoder.encode("fresh"), { flag: "wx" });
    await next.release(file.ino, file.fh);
    await next.forget(file.ino, 1);
    assert.deepEqual([...entries.keys()], ["fresh"]);
  });
}

test("small empty directories reuse their arrays during repeated insertions", async () => {
  const store = new MemoryStore();
  const fs = store.createFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const entries = store["root"].entries;
  const name = encoder.encode("file");
  let keys: string[] | undefined;
  let values: typeof entries._vals | undefined;
  for (let round = 0; round < 32; round++) {
    const file = await fs.create!(fs.root, name, { flag: "wx" });
    await fs.release(file.ino, file.fh);
    await fs.forget(file.ino, 1);
    keys ??= entries._keys;
    values ??= entries._vals;
    await fs.unlink!(fs.root, name);
    assert.equal(entries._keys, keys);
    assert.equal(entries._vals, values);
    assert.equal(entries.size, 0);
  }
});
