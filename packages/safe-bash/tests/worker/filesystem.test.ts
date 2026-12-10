import { createMountFuseFileSystem, readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";

import { createFilesystemHost, createFilesystemClient } from "../../src/worker/filesystem.js";

test("worker filesystem preserves native inode, revision, handle and append receipts", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new TextEncoder().encode("old"));
  const host = createFilesystemHost(memory);
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal));
    receive?.(value);
    return value;
  });
  const file = await resolveFusePath(client, "/file");
  const alias = await resolveFusePath(client, "/file");
  assert.equal(file.ino, alias.ino);
  assert.equal(file.attr.revision, alias.attr.revision);
  const handle = await client.open(file.ino, { access: "readwrite" });
  const appended = await client.append!(file.ino, handle, new TextEncoder().encode(" new"));
  assert.deepEqual(appended, { count: 4, position: 7n });
  assert.equal(new TextDecoder().decode(await client.read(file.ino, handle, 0n, 7)), "old new");
  assert.equal((await client.getattr(file.ino, handle)).size, 7n);
  await client.release(file.ino, handle);
  await file.forget(); await alias.forget();
  await client.destroy();
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/file")), "old new");
});

test("worker filesystem keeps publication revision guards and streams bytes with backpressure", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new TextEncoder().encode("old"));
  const host = createFilesystemHost(memory);
  const sources = new Map<number, AsyncIterable<Uint8Array>>();
  let sequence = 0;
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal,
      id => sources.get(id)!));
    receive?.(value); return value;
  }, source => { const id = ++sequence; sources.set(id, source); return { id, close: async () => { sources.delete(id); } }; });
  const original = await resolveFusePath(client, "/file");
  let pulled = 0;
  const source = async function* () { pulled++; yield new TextEncoder().encode("new"); };
  const result = await client.publish!(client.root, new TextEncoder().encode("file"), source(), { expected: original.attr.revision! });
  assert.equal(pulled, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(client, "/file")), "new");
  await assert.rejects(client.publish!(client.root, new TextEncoder().encode("file"), source(), { expected: original.attr.revision! }), { code: "EAGAIN" });
  assert.equal(new TextDecoder().decode(await readFuseFile(client, "/file")), "new");
  assert.equal(sources.size, 0);
  await client.forget(result.ino, 1); await original.forget(); await client.destroy();
});

test("worker filesystem rejects forged wire markers and foreign inode authority", async () => {
  const memory = createMemoryFuseFileSystem();
  const host = createFilesystemHost(memory);
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal));
    receive?.(value); return value;
  });
  await assert.rejects(client.getattr({ fuseToken: 1 } as never), { code: "EBADF" });
  await assert.rejects(client.getattr(createMemoryFuseFileSystem().root), { code: "EBADF" });
  await client.destroy();
});

test("worker filesystem releases cancelled acquisition receipts without replacing the cancellation", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new Uint8Array());
  const host = createFilesystemHost(memory);
  const reason = new Error("cancelled after native open");
  const cleanupFailure = new Error("release failed");
  let releases = 0;
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal));
    receive?.(value);
    if (operation === "open") throw reason;
    if (operation === "release") { releases++; throw cleanupFailure; }
    return value;
  });
  const file = await resolveFusePath(client, "/file");
  await assert.rejects(client.open(file.ino, { access: "read" }), error => error === reason);
  assert.equal(releases, 1);
  await file.forget(); await client.destroy();
});

test("worker filesystem preserves falsey publication failures through source retirement", async () => {
  const memory = createMemoryFuseFileSystem();
  const host = createFilesystemHost(memory);
  let closed = 0;
  const client = createFilesystemClient(structuredClone(host.data), async () => { throw null; },
    () => ({ id: 1, async close() { closed++; throw new Error("source cleanup failed"); } }));
  let caught = false;
  try { await client.publish!(client.root, new TextEncoder().encode("file"), { async *[Symbol.asyncIterator]() {} }, { expected: null }); }
  catch (error) { caught = true; assert.equal(error, null); }
  assert.equal(caught, true); assert.equal(closed, 1);
  await host.close();
});

test("worker filesystem retains native tree cleanup capabilities", async () => {
  const memory = createMemoryFuseFileSystem();
  const host = createFilesystemHost(memory);
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal));
    receive?.(value); return value;
  });
  const name = new TextEncoder().encode("tree");
  const directory = await client.mkdir!(client.root, name, 0o700, { ownCleanup: true });
  assert.ok(directory.cleanup);
  await client.checkTreeCleanup!(directory.cleanup, directory.ino);
  await directory.cleanup.remove();
  await assert.rejects(resolveFusePath(client, "/tree"), { code: "ENOENT" });
  await directory.cleanup.close();
  await client.forget(directory.ino, 1);
  await client.destroy();
});

test("worker filesystem reserves bounded handle slots before acquisition and until release settles", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new Uint8Array(128));
  const original = memory.release.bind(memory);
  let settle!: () => void;
  const gate = new Promise<void>(resolve => { settle = resolve; });
  memory.release = async (...args) => { await gate; await original(...args); };
  const host = createFilesystemHost(memory, new AbortController().signal, { handles: 1, readBytes: 16 });
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal));
    receive?.(value); return value;
  });
  const file = await resolveFusePath(client, "/file");
  const opening = client.open(file.ino, { access: "read" });
  await assert.rejects(client.open(file.ino, { access: "read" }), { code: "EMFILE" });
  const handle = await opening;
  assert.equal((await client.read(file.ino, handle, 0n, 128)).length, 16);
  const releasing = client.release(file.ino, handle);
  await assert.rejects(client.open(file.ino, { access: "read" }), { code: "EMFILE" });
  settle(); await releasing;
  await client.release(file.ino, await client.open(file.ino, { access: "read" }));
  await file.forget(); await host.close();
});

test("worker filesystem retires native leases when its invocation signal aborts", async () => {
  const memory = createMemoryFuseFileSystem();
  const original = memory.release.bind(memory);
  let releases = 0;
  memory.release = async (...args) => { releases++; await original(...args); };
  const controller = new AbortController();
  const host = createFilesystemHost(memory, controller.signal);
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal));
    receive?.(value); return value;
  });
  await client.createAnonymous!(client.root, 0o600);
  controller.abort(); await host.close();
  assert.equal(releases, 1);
  await assert.rejects(client.getattr(client.root), { code: "EBADF" });
});

for (const rejected of [false, true]) test(`worker mkdir retains mode restoration through cancellation: rejected=${rejected}`, async () => {
  const memory = createMemoryFuseFileSystem(), backing = memory;
  const events: string[] = [];
  const mkdir = backing.mkdir!, forget = backing.forget;
  backing.mkdir = async (...args) => {
    assert.equal(args[3]?.restoreMode, 0o500);
    const entry = await mkdir(...args);
    return { ...entry, modeRestore: { async restore() { events.push("restore"); } } };
  };
  backing.forget = async (...args) => { events.push("forget"); await forget(...args); };
  const host = createFilesystemHost(backing);
  const reason = false;
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal));
    receive?.(value);
    if (operation === "mkdir" && rejected) throw reason;
    return value;
  });
  try {
    const creating = client.mkdir!(client.root, new TextEncoder().encode("dir"), 0o700, { restoreMode: 0o500 });
    if (rejected) await assert.rejects(creating, error => error === reason);
    else {
      const entry = await creating;
      await entry.modeRestore!.restore();
      await entry.modeRestore!.restore();
      await client.forget(entry.ino, 1);
    }
    await host.close();
    assert.deepEqual(events, ["restore", "forget"]);
  } finally { await host.close(); await backing.destroy(); }
});


test("worker compares mount aliases using native retained authority without wire identity metadata", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", Uint8Array.of(1));
  const backing = memory;
  const fs = createMountFuseFileSystem([
    { path: "/", core: backing, readOnly: false },
    { path: "/alias", core: backing, readOnly: false },
  ]);
  const host = createFilesystemHost(fs);
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const result = structuredClone(await host.invoke(operation, structuredClone(args), signal));
    receive?.(result); return result;
  });
  try {
    const first = await resolveFusePath(client, "/file"), alias = await resolveFusePath(client, "/alias/file");
    assert.notEqual(first.ino, alias.ino);
    assert.equal(await client.sameInode!(first.ino, alias.ino), true);
    await assert.rejects(client.sameInode!(first.ino, alias.ino, { signal: AbortSignal.abort(false) }), reason => reason === false);
    await first.forget();
    await assert.rejects(client.sameInode!(first.ino, alias.ino), { code: "EBADF" });
    await alias.forget();
  } finally { await client.destroy(); await fs.destroy(); await backing.destroy(); }
});

for (const writeOperation of ["write", "append"] as const) test(`worker admission forwards required ${writeOperation} before acquisition`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new TextEncoder().encode("old"));
  const backing = { ...memory };
  delete backing[writeOperation];
  let acquired = 0;
  backing.open = async (...args) => { acquired++; return memory.open(...args); };
  backing.create = async (...args) => { acquired++; return memory.create!(...args); };
  const host = createFilesystemHost(backing);
  const client = createFilesystemClient(structuredClone(host.data), async (operation, args, signal, receive) => {
    const value = structuredClone(await host.invoke(operation, structuredClone(args), signal));
    receive?.(value); return value;
  });
  try {
    const entry = await resolveFusePath(client, "/file");
    await assert.rejects(client.open(entry.ino, { access: "write", writeOperation }), { code: "ENOTSUP" });
    await assert.rejects(client.create!(client.root, new TextEncoder().encode("new"), { flag: "w", writeOperation }), { code: "ENOTSUP" });
    assert.equal(acquired, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/file")), "old");
    await assert.rejects(statFusePath(memory, "/new"), { code: "ENOENT" });
    const metadata = await client.open(entry.ino, { access: "write" });
    await client.release(entry.ino, metadata);
    await entry.forget();
  } finally { await client.destroy(); }
});
