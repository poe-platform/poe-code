import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PagedStorage, PagedStorageCache } from "@poe-code/safe-fs/storage";
import { DocumentStore, StoredSequence } from "./document-store.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await mkdirFusePath(fs, "/scratch");
  let reads = 0, writes = 0;
  const guarded = { ...core,
async read(...args: Parameters<NonNullable<typeof core.read>>) {
    reads++;
    assert.ok(args[3] <= 16384);
    return core.read!(...args);
},
async write(...args: Parameters<NonNullable<typeof core.write>>) {
    writes++;
    assert.ok(args[3].byteLength <= 16384);
    return core.write!(...args);
},
};
  const cache = new PagedStorageCache(2);
  const storage = new PagedStorage({ fs: guarded, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 2, cache);
  return { storage, tree: new DocumentStore(storage), fs, cache, io: () => ({ reads, writes }) };
}

async function children(tree: DocumentStore, parent: number) {
  const result: number[] = [];
  for await (const node of tree.children(parent)) result.push(node);
  return result;
}

test("stored DOM repairs both sibling directions when moving and detaching subtrees", async () => {
  const f = await fixture(), { tree } = f;
  try {
    const root = await tree.create("document"), a = await tree.create("element"), b = await tree.create("element"), c = await tree.create("text");
    await tree.attach(root, a); await tree.attach(root, b); await tree.attach(a, c);
    await tree.attach(root, c, b);
    assert.deepEqual(await children(tree, root), [a, c, b]);
    assert.deepEqual(await children(tree, a), []);
    assert.equal((await tree.read(a)).childCount, 0);
    assert.equal((await tree.read(root)).childCount, 3);
    assert.equal((await tree.read(c)).previous, a);
    assert.equal((await tree.read(c)).next, b);
    assert.equal((await tree.read(b)).previous, c);
    await tree.detach(a);
    await tree.attach(root, a);
    assert.deepEqual(await children(tree, root), [c, b, a]);
    await tree.detach(c); await tree.detach(b); await tree.detach(a);
    const empty = await tree.read(root);
    assert.equal(empty.first, 0); assert.equal(empty.last, 0); assert.equal(empty.childCount, 0);
    assert.equal((await tree.read(a)).parent, 0);
  } finally { await f.storage.close(); }
});

test("stored attribute clones preserve namespace/order without aliasing replacement links", async () => {
  const f = await fixture(), { tree } = f;
  try {
    const node = await tree.create("element", { namespace: "svg", name: 17 });
    await tree.attribute(node, 101, 201, "none");
    await tree.attribute(node, 102, 202, "xlink");
    const clone = await tree.clone(node);
    const entries = [];
    for await (const attribute of tree.attributes(clone)) entries.push(attribute);
    assert.deepEqual(entries.map(a => [a.name, a.value, a.namespace]), [[101, 201, "none"], [102, 202, "xlink"]]);
    await tree.replaceAttribute(entries[0]!.id, 999);
    const original = [];
    for await (const attribute of tree.attributes(node)) original.push(attribute.value);
    assert.deepEqual(original, [201, 202]);
    assert.equal((await tree.read(clone)).namespace, "svg");
    assert.equal((await tree.read(clone)).name, 17);
    assert.equal((await tree.read(clone)).parent, 0);
  } finally { await f.storage.close(); }
});

test("wide stored DOM spills through caller handles within the shared page bound", async () => {
  const f = await fixture(), { tree } = f;
  try {
    const root = await tree.create("document");
    for (let index = 0; index < 2048; index++) {
      const child = await tree.create("element", { name: index + 1 });
      await tree.attach(root, child);
      assert.ok(f.cache.residentBytes <= 32768);
      assert.ok(tree.residentNodes <= 512);
    }
    let count = 0;
    for await (const child of tree.children(root)) {
      assert.equal((await tree.read(child)).name, ++count);
      assert.ok(f.cache.residentBytes <= 32768);
      assert.ok(tree.residentNodes <= 512);
    }
    assert.equal(count, 2048);
    assert.ok(f.io().reads > 0); assert.ok(f.io().writes > 0);
  } finally { await f.storage.close(); }
  assert.deepEqual(await readFuseDirectory(f.fs, "/scratch"), []);
});

test("stored sequences support parser stack and adoption-agency edits across growth", async () => {
  const f = await fixture(), sequence = new StoredSequence(f.storage), expected: number[] = [];
  try {
    for (let index = 0; index < 5000; index++) { await sequence.push(index); expected.push(index); }
    await sequence.splice(0, 0, -1); expected.unshift(-1);
    await sequence.splice(sequence.length, 0, 99999); expected.push(99999);
    for (let index = 0; index < 40; index++) {
      const at = index * 71;
      await sequence.splice(at, 2, 9000 + index); expected.splice(at, 2, 9000 + index);
    }
    assert.equal(sequence.length, expected.length);
    assert.ok(sequence.residentBytes <= 16384);
    for (let index = 0; index < expected.length; index++) assert.equal(await sequence.get(index), expected[index]);
    assert.equal(await sequence.indexOf(9039), expected.indexOf(9039));
    assert.equal(await sequence.indexOf(-2), -1);
    await sequence.truncate(3); expected.length = 3;
    while (expected.length) assert.equal(await sequence.pop(), expected.pop());
    assert.equal(await sequence.pop(), undefined);
    assert.ok(f.cache.residentBytes <= 32768);
  } finally { await f.storage.close(); }
});

test("absent attribute fragments iterate empty while absent node reads still fail", async () => {
  const { tree, storage } = await fixture();
  try {
    const attributes = [];
    for await (const attribute of tree.attributes(0)) attributes.push(attribute);
    assert.deepEqual(attributes, []);
    await assert.rejects(tree.read(0), { code: "E_OWNERSHIP" });
    const clone = await tree.clone(await tree.create("element"));
    assert.equal((await tree.read(clone)).attributeCount, 0);
    assert.equal((await tree.attributes(clone).next()).done, true);
  } finally { await storage.close(); }
});

test("stored DOM coalesces resident mutations and persists them before eviction", async t => {
  const f = await fixture(), { tree, storage } = f;
  const read = t.mock.method(storage, "read"), write = t.mock.method(storage, "write");
  try {
    const root = await tree.create("element", { name: 123, namespace: "svg" });
    const original = await tree.read(root);
    const writes = write.mock.callCount();
    for (let count = 1; count <= 100; count++) await tree.patch(root, { childCount: count });
    assert.equal(read.mock.callCount(), 0, "New records must already be cached");
    assert.equal(write.mock.callCount(), writes, "Resident patches must share one eventual write");
    assert.equal(original.childCount, 0, "Read snapshots must survive later patches");
    for (let count = 0; count < 512; count++) await tree.create("text");
    assert.equal(tree.residentNodes, 512);
    const persisted = await new DocumentStore(storage).read(root);
    assert.equal(persisted.childCount, 100);
    assert.equal(persisted.name, 123);
    assert.equal(persisted.namespace, "svg");
    assert.deepEqual(await tree.read(root), persisted);
  } finally { await storage.close(); }
});

test("failed dirty-node eviction retains the latest node for a retry", async t => {
  const f = await fixture(), { tree, storage } = f;
  try {
    const root = await tree.create("element");
    await tree.patch(root, { data: 42 });
    for (let count = 0; count < 511; count++) await tree.create("text");
    const failure = new Error("backing write failed"), write = storage.write;
    const mock = t.mock.method(storage, "write", async (id: number, bytes: Uint8Array) => {
      if (id === root) throw failure;
      await write.call(storage, id, bytes);
    });
    await assert.rejects(tree.create("text"), error => error === failure);
    assert.equal(tree.residentNodes, 512);
    mock.mock.restore();
    await tree.create("text");
    assert.equal((await new DocumentStore(storage).read(root)).data, 42);
  } finally { await storage.close(); }
});

test("stored parser stacks coalesce writes within their bounded window", async t => {
  const f = await fixture(), sequence = new StoredSequence(f.storage);
  const write = t.mock.method(f.storage, "write");
  try {
    for (let index = 0; index < 100; index++) {
      await sequence.push(index);
      assert.equal(await sequence.pop(), index);
    }
    assert.equal(write.mock.callCount(), 0, "Short-lived stack entries need no backing writes");
    await sequence.push(123);
    for (let index = 1; index < 4097; index++) await sequence.push(index);
    assert.equal(await sequence.get(0), 123);
    assert.equal(await sequence.get(4096), 4096);
    assert.ok(write.mock.callCount() < 20, `Performed ${write.mock.callCount()} writes`);
    assert.ok(sequence.residentBytes <= 16384);
  } finally { await f.storage.close(); }
});
