import { readFuseDirectory, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { ShufStorage, IntegerTable } from "./storage.js";

function context(): CommandContext {
  return { command: "shuf", args: [], fs: createMemoryFuseFileSystem(), cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} } };
}

test("paged storage spills through the supplied filesystem and removes only its own file", async () => {
  const ctx = context();
  const store = new ShufStorage(ctx, 2);
  const bytes = Uint8Array.from({ length: 100_000 }, (_, i) => i % 251);
  const start = await store.append(bytes);
  assert.deepEqual(await readFuseDirectory(ctx.fs, "/"), []);
  for (let offset = 0; offset < bytes.length; offset += 997) {
    assert.deepEqual(await store.read(start + offset, Math.min(997, bytes.length - offset)), bytes.slice(offset, offset + 997));
  }
  await store.write(start + 16_380, Uint8Array.of(3, 2, 1, 0, 255, 254));
  assert.deepEqual(await store.read(start + 16_380, 6), Uint8Array.of(3, 2, 1, 0, 255, 254));
  await store.close();
  await store.close();
  assert.deepEqual(await readFuseDirectory(ctx.fs, "/"), []);
});

test("integer tables preserve sparse 64-bit keys and zero values after cache eviction", async () => {
  const ctx = context();
  const store = new ShufStorage(ctx, 2);
  const table = new IntegerTable(store, 16);
  const other = new IntegerTable(store);
  for (let i = 0n; i < 128n; i++) await table.set(i << 56n, i);
  await table.set((1n << 64n) - 1n, (1n << 64n) - 2n);
  await other.set(0n, 42n);
  for (let i = 0n; i < 128n; i++) assert.equal(await table.get(i << 56n), i);
  assert.equal(await table.get((1n << 64n) - 1n), (1n << 64n) - 2n);
  assert.equal(await table.get(1n), undefined);
  assert.equal(await other.get(0n), 42n);
  await store.close();
  assert.deepEqual(await readFuseDirectory(ctx.fs, "/"), []);
});

test("small storage neither opens files nor requires filesystem mutation", async () => {
  const ctx = context();
  const store = new ShufStorage({ ...ctx, fs: new Proxy(ctx.fs, { get() { throw new Error("unexpected filesystem access"); } }) });
  const start = await store.append(Uint8Array.of(1, 2, 3));
  assert.deepEqual(await store.read(start, 3), Uint8Array.of(1, 2, 3));
  await store.close();
});

test("anonymous spill cleanup leaves newly created namespace entries alone", async () => {
  const ctx = context();
  const path = "/unrelated";
  const fs = ctx.fs;
  const store = new ShufStorage({ ...ctx, fs }, 1);
  await store.append(new Uint8Array(40_000));
  assert.deepEqual(await readFuseDirectory(ctx.fs, "/"), []);
  await writeFuseFile(ctx.fs, path, Uint8Array.of(7));
  await store.close();
  assert.deepEqual(await readFuseFile(ctx.fs, path), Uint8Array.of(7));
});

test("cancellation drains a late spill acquisition before cleanup", async () => {
  const ctx = context();
  let acquired!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { acquired = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const fs = new Proxy(ctx.fs, { get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof target.createAnonymous>>) => {
      const descriptor = await target.createAnonymous!(...args);
      acquired(); await held;
      return descriptor;
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const store = new ShufStorage({ ...ctx, fs }, 1);
  const writing = assert.rejects(store.append(new Uint8Array(40_000)), (error: unknown) => (error as { code?: string }).code === "ECANCELED");
  await started;
  let closed = false;
  const closing = store.close().then(() => { closed = true; });
  await Promise.resolve();
  assert.equal(closed, false);
  release();
  await Promise.all([writing, closing]);
  assert.deepEqual(await readFuseDirectory(ctx.fs, "/"), []);
});

test("spill storage handles short retained reads and writes", async () => {
  const ctx = context();
  const fs = new Proxy(ctx.fs, { get(target, key) {
    if (key === "read") return (...args: Parameters<FuseFileSystem["read"]>) => target.read(args[0], args[1], args[2], Math.min(args[3], 997), args[4]);
    if (key === "write") return (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => target.write!(args[0], args[1], args[2], args[3].subarray(0, 997), args[4]);
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const store = new ShufStorage({ ...ctx, fs }, 1);
  const bytes = Uint8Array.from({ length: 40_000 }, (_, i) => i % 251);
  const start = await store.append(bytes);
  assert.deepEqual(await store.read(start, 16384), bytes.slice(0, 16384));
  assert.deepEqual(await store.read(start + 32_000, 8000), bytes.slice(32_000));
  await store.close();
  assert.deepEqual(await readFuseDirectory(ctx.fs, "/"), []);
});

test("anonymous spill handles retire without publishing scratch payloads", async () => {
  const ctx = context();
  let staged = 0, replayed = 0, retired = 0;
  const fs = new Proxy(ctx.fs, { get(target, key) {
    if (key === "publish" || key === "create") return () => { assert.fail("scratch data must never be published"); };
    if (key === "write") return (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => { assert.ok(args[3].length <= 16384); staged++; return target.write!(...args); };
    if (key === "read") return (...args: Parameters<FuseFileSystem["read"]>) => { replayed++; return target.read(...args); };
    if (key === "release") return (...args: Parameters<FuseFileSystem["release"]>) => { retired++; return target.release(...args); };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const storage = new ShufStorage({ ...ctx, fs }, 1);
  const bytes = new Uint8Array(100_000).fill(42);
  const start = await storage.append(bytes);
  assert.deepEqual(await storage.read(start, 16384), bytes.slice(0, 16384));
  assert.deepEqual(await storage.read(start + 80_000, 10000), bytes.slice(80_000, 90000));
  await storage.close();
  assert.ok(staged > 1 && replayed > 0);
  assert.equal(retired, 1);
  assert.deepEqual(await readFuseDirectory(ctx.fs, "/"), []);
});
