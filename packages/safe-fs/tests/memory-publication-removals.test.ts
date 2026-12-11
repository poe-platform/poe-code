import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import type { FuseEntryBinding } from "../src/contracts/fuse.js";
import { toByteSource } from "../src/contracts/io.js";
import { MemoryStore } from "../src/fs/memory/store.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (text: string) => new TextEncoder().encode(text);

test("publication companion validation copies at most linear target entries", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const count = 256, remove: FuseEntryBinding[] = [];
  for (let i = 0; i < count; i++) {
    const name = bytes(`f${i}`);
    await writeFuseFile(fs, `/f${i}`, new Uint8Array());
    const entry = await fs.lookup(fs.root, name);
    remove.push({ parent: fs.root, name, expected: entry.attr.revision! });
    await fs.forget(entry.ino, 1);
  }
  const slice = Array.prototype.slice;
  let copied = 0;
  Array.prototype.slice = function (...args) {
    const result = slice.apply(this, args);
    // Count target-prefix copies without counting unrelated arrays or wall time.
    if (this.length === count && typeof this[0]?.parent === "object"
      && typeof this[0]?.name === "string" && this[0]?.node) copied += result.length;
    return result;
  };
  try {
    const result = await fs.publish!(fs.root, bytes("result"), toByteSource("ok"), { expected: null, remove });
    await fs.forget(result.ino, 1);
  } finally { Array.prototype.slice = slice; }
  assert.deepEqual(await readFuseFile(fs, "/result"), bytes("ok"));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => entry.name), [bytes("result")]);
  assert.ok(copied <= 8 * count, `companion validation copied ${copied} target entries`);
});

for (const exists of [false, true]) for (const overlap of [false, true]) {
  test(`rejects ${overlap ? "destination overlap" : "duplicate companions"} before consuming source (exists=${exists})`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    if (exists) await writeFuseFile(fs, "/companion", bytes("old"));
    const entry = exists ? await fs.lookup(fs.root, bytes("companion")) : undefined;
    const binding = { parent: fs.root, name: bytes("companion"), expected: entry?.attr.revision ?? null };
    let acquired = false;
    const source = { [Symbol.asyncIterator]() { acquired = true; return toByteSource("new")[Symbol.asyncIterator](); } };
    await assert.rejects(fs.publish!(fs.root, bytes(overlap ? "companion" : "result"), source, {
      expected: overlap ? binding.expected : null,
      remove: overlap ? [binding] : [binding, { ...binding, name: bytes("companion") }],
    }), { code: "EINVAL" });
    assert.equal(acquired, false);
    if (entry) {
      assert.deepEqual(await readFuseFile(fs, "/companion"), bytes("old"));
      await fs.forget(entry.ino, 1);
    }
    await assert.rejects(fs.lookup(fs.root, bytes("result")), { code: "ENOENT" });
  });
}

test("same companion name in distinct parents uses object identity even with equal inode numbers", async () => {
  const store = new MemoryStore(), fs = store.createFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const left = await fs.mkdir!(fs.root, bytes("left"), 0o755);
  const right = await fs.mkdir!(fs.root, bytes("right"), 0o755);
  // Public inode numbers can collide; retained parent references still differ.
  store["root"].entries.get("right")!.ino = store["root"].entries.get("left")!.ino;
  const remove: FuseEntryBinding[] = [];
  for (const [path, parent] of [["left", left.ino], ["right", right.ino]] as const) {
    await writeFuseFile(fs, `/${path}/result`, bytes(path));
    const entry = await fs.lookup(parent, bytes("result"));
    remove.push({ parent, name: bytes("result"), expected: entry.attr.revision! });
    await fs.forget(entry.ino, 1);
  }
  const result = await fs.publish!(fs.root, bytes("result"), toByteSource("ok"), { expected: null, remove });
  assert.deepEqual(await readFuseFile(fs, "/result"), bytes("ok"));
  for (const parent of [left, right]) {
    await assert.rejects(fs.lookup(parent.ino, bytes("result")), { code: "ENOENT" });
    await fs.forget(parent.ino, 1);
  }
  await fs.forget(result.ino, 1);
});

test.each([false, true])("companion absence is checked before source and at commit (race=%s)", async race => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  if (!race) await writeFuseFile(fs, "/companion", bytes("racer"));
  let acquired = false;
  const source = (async function* () {
    acquired = true;
    await writeFuseFile(fs, "/companion", bytes("racer"));
    yield bytes("new");
  })();
  await assert.rejects(fs.publish!(fs.root, bytes("result"), source, {
    expected: null, remove: [{ parent: fs.root, name: bytes("companion"), expected: null }],
  }), { code: "EAGAIN" });
  assert.equal(acquired, race);
  assert.deepEqual(await readFuseFile(fs, "/companion"), bytes("racer"));
  await assert.rejects(fs.lookup(fs.root, bytes("result")), { code: "ENOENT" });
});
