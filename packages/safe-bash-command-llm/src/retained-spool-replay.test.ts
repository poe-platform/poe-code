import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createLlmSpool } from "./retained-spool.js";

test("retained spool supports repeated reads and early-return ownership release", async () => {
 const fs = createMemoryFuseFileSystem();
 const spool = await createLlmSpool(fs, "/", new AbortController().signal);
 const input = new Uint8Array(40000).fill(42);
 try {
  await spool.write(input);
  const first = spool.replay()[Symbol.asyncIterator]();
  assert.equal((await first.next()).value?.length, 16384);
  await assert.rejects(spool.replay()[Symbol.asyncIterator]().next(), { code: "EBUSY" });
  await first.return?.();
  for (let pass = 0; pass < 2; pass++) {
   const chunks = [];
   for await (const chunk of spool.replay()) chunks.push(chunk);
   assert.deepEqual(Buffer.concat(chunks), Buffer.from(input));
  }
  await assert.rejects(spool.write(Uint8Array.of(1)), { code: "EBADF" });
 } finally { await spool.close(); }
 assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("sealing excludes writes and caches finish failures", async () => {
 const backing = createMemoryFuseFileSystem();
 let entered!: () => void, release!: () => void, finishes = 0;
 const started = new Promise<void>(resolve => { entered = resolve; });
 const barrier = new Promise<void>(resolve => { release = resolve; });
 const core=backing;
 const fs={...core, async flush() {finishes++;entered();await barrier;throw new Error("finish failed");}};
 const spool = await createLlmSpool(fs, "/", new AbortController().signal);
 try {
  await spool.write(Uint8Array.of(42));
  const pending = spool.replay()[Symbol.asyncIterator]().next();
  await started;
  await assert.rejects(spool.write(Uint8Array.of(1)), { code: "EBADF" });
  await assert.rejects(spool.replay()[Symbol.asyncIterator]().next(), { code: "EBUSY" });
  release();
  await assert.rejects(pending, /finish failed/);
  await assert.rejects(spool.replay()[Symbol.asyncIterator]().next(), /finish failed/);
  assert.equal(finishes, 1);
 } finally { release(); await spool.close(); }
 assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});

test("replay retains its anonymous handle and validates identity on every pass", async () => {
 const backing = createMemoryFuseFileSystem();
 let opens = 0, closes = 0, changed = false;
 const core=backing;
 const fs={...core, async createAnonymous(...args:Parameters<NonNullable<typeof core.createAnonymous>>) {opens++;return core.createAnonymous!(...args);},
  async getattr(...args:Parameters<typeof core.getattr>) {const stat=await core.getattr(...args);return changed?{...stat,mtimeNs:(stat.mtimeNs??0n)+1n}:stat;},
  async release(...args:Parameters<typeof core.release>) {closes++;return core.release(...args);}};
 const spool = await createLlmSpool(fs, "/", new AbortController().signal);
 try {
  await spool.write(Uint8Array.of(42));
  for (let pass = 0; pass < 2; pass++) {
   for await (const chunk of spool.replay()) assert.deepEqual(chunk, Uint8Array.of(42));
  }
  assert.equal(opens, 1);
  changed = true;
  await assert.rejects(spool.replay()[Symbol.asyncIterator]().next(), { code: "EBUSY" });
 } finally { await spool.close(); await spool.close(); }
 assert.equal(closes, 1);
 await assert.rejects(spool.replay()[Symbol.asyncIterator]().next(), { code: "EBADF" });
 assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});

test("an active write excludes sealing and concurrent writes", async () => {
 const backing = createMemoryFuseFileSystem();
 let entered!: () => void, release!: () => void;
 const started = new Promise<void>(resolve => { entered = resolve; });
 const barrier = new Promise<void>(resolve => { release = resolve; });
 const core=backing;
 const fs={...core, async write(...args:Parameters<NonNullable<typeof core.write>>) {entered();await barrier;return core.write!(...args);}};
 const spool = await createLlmSpool(fs, "/", new AbortController().signal);
 try {
  const pending = spool.write(Uint8Array.of(42));
  await started;
  await assert.rejects(spool.write(Uint8Array.of(1)), { code: "EBUSY" });
  await assert.rejects(spool.replay()[Symbol.asyncIterator]().next(), { code: "EBUSY" });
  release(); await pending;
  for await (const chunk of spool.replay()) assert.deepEqual(chunk, Uint8Array.of(42));
 } finally { release(); await spool.close(); }
});

test("independent spool leases retire partial reads without consuming the owner", async () => {
 const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
 const spool = await createLlmSpool(fs, "/", signal);
 await spool.write(new Uint8Array(40000).fill(42));
 const first = await spool.lease(signal), second = await spool.lease(signal);
 const partial = first.bytes[Symbol.asyncIterator]();
 assert.equal((await partial.next()).value?.length, 16384);
 await first.dispose();
 await assert.rejects(partial.next(), {code: "EBADF"});
 let size = 0; for await (const chunk of second.bytes) {size += chunk.length; assert.ok(chunk.length <= 16384);}
 assert.equal(size, 40000);
 await second.dispose();
 const third = await spool.lease(signal);
 await spool.close();
 await assert.rejects(third.bytes[Symbol.asyncIterator]().next(), {code: "EBADF"});
 await assert.rejects(spool.lease(signal), {code: "EBADF"});
 assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("cancelling a pending lease read leaves the spool available for another request", async () => {
 const backing = createMemoryFuseFileSystem(), parent = new AbortController(), cancelled = new AbortController();
 let opens = 0, retired = false, entered!: () => void, release!: () => void;
 const started = new Promise<void>(resolve => {entered = resolve;});
 const barrier = new Promise<void>(resolve => {release = resolve;});
 const core=backing;
 let firstHandle: Awaited<ReturnType<typeof core.open>> | undefined;
 const fs={...core, async open(...args:Parameters<typeof core.open>) {const handle=await core.open(...args);if(++opens===1)firstHandle=handle;return handle;},
  async read(...args:Parameters<typeof core.read>) {if(args[1]===firstHandle){entered();await barrier;return Uint8Array.of(42);}return core.read(...args);},
  async release(...args:Parameters<typeof core.release>) {if(args[1]===firstHandle)retired=true;return core.release(...args);}};
 const spool = await createLlmSpool(fs, "/", parent.signal);
 try {
  await spool.write(Uint8Array.of(42));
  const first = await spool.lease(cancelled.signal);
  const pending = first.bytes[Symbol.asyncIterator]().next();
  await started; cancelled.abort(new Error("cancel reader")); await first.dispose();
  assert.ok(retired);
  const second = await spool.lease(parent.signal);
  for await (const bytes of second.bytes) assert.deepEqual(bytes, Uint8Array.of(42));
  await second.dispose();
  release(); await assert.rejects(pending, {code: "EBADF"});
 } finally {release(); await spool.close();}
 assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});
