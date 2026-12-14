import { iterateFuseDirectory, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext, type FuseFileSystem, type InvocationCleanup } from "safe-bash-contracts";
import { settings } from "safe-bash-io-engine/commands/archive/internal";
import { ZipScope } from "./zip/safety.js";
import { createZipScratchFactory } from "./zip/scratch.js";

function fixture(fs: FuseFileSystem, cleanups: InvocationCleanup[] = [], maxArchiveBytes?: number) {
  const context: CommandContext = { command: "zip", args: [], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  return new ZipScope(context, settings({ limits: { chunkSize: 1024, maxBufferedFileBytes: 1, ...(maxArchiveBytes === undefined ? {} : { maxArchiveBytes }) } }));
}

test("ZIP metadata scratch seals immutable ranges, bounds writes and releases early runs", async () => {
  const memory = createMemoryFuseFileSystem();
  let largest = 0, active = 0, peak = 0;
  const core = memory;
  const fs: FuseFileSystem = { ...core,
    async createAnonymous(...args) { const created = await core.createAnonymous!(...args); active++; peak = Math.max(peak, active); return created; },
    async write(...args) { largest = Math.max(largest, args[3].length); return core.write!(...args); },
    async release(...args) { await core.release(...args); active--; },
  };
  const cleanups: InvocationCleanup[] = [];
  const scope = fixture(fs, cleanups);
  const factory = createZipScratchFactory(scope, "/");
  for (let run = 0; run < 100; run++) {
    const scratch = await factory();
    const bytes = new Uint8Array(10003).fill(run);
    await scratch.append(bytes);
    bytes.fill(255);
    const source = await scratch.finish();
    assert.equal(source.size, 10003);
    assert.deepEqual(await source.read(997, 29), new Uint8Array(29).fill(run));
    await assert.rejects(scratch.append(Uint8Array.of(1)), /sealed|closed/);
    await scratch.close();
    await assert.rejects(source.read(0, 1));
  }
  assert.equal(cleanups.length, 2, "one scope callback and one factory callback, independent of run count");
  assert.equal(peak, 1); assert.equal(active, 0); assert.ok(largest <= 1024);
  await factory.close();
  assert.equal(active, 0);
  assert.deepEqual(await readFuseDirectory(memory, "/"), []);
  await scope.close();
});

test("ZIP metadata scratch cleanup drains a staged writer and rejects further admission", async () => {
  const memory = createMemoryFuseFileSystem();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  let writing = false, removed = false;
  const core = memory;
  const fs: FuseFileSystem = { ...core,
    async write(...args) { writing = true; enter(); await held; try { return await core.write!(...args); } finally { writing = false; } },
    async release(...args) { assert.equal(writing, false); removed = true; await core.release(...args); },
  };
  const scope = fixture(fs);
  const factory = createZipScratchFactory(scope, "/");
  const scratch = await factory();
  const write = scratch.append(Uint8Array.of(1, 2)).catch(error => error);
  await entered;
  let done = false;
  const closing = factory.close().then(() => { done = true; });
  await setImmediate();
  assert.equal(done, false); assert.equal(removed, false);
  await assert.rejects(factory());
  release(); await write; await closing;
  assert.equal(removed, true);
  assert.deepEqual(await readFuseDirectory(memory, "/"), []);
  await scope.close();
});

test("ZIP metadata scratch rejects an externally changed sealed anonymous run", async () => {
  const memory = createMemoryFuseFileSystem();
  const core = memory;
  let created: Awaited<ReturnType<NonNullable<FuseFileSystem["createAnonymous"]>>> | undefined;
  const fs: FuseFileSystem = { ...core, async createAnonymous(...args) { return created = await core.createAnonymous!(...args); } };
  const scope = fixture(fs);
  const factory = createZipScratchFactory(scope, "/");
  const scratch = await factory();
  await scratch.append(Uint8Array.of(1, 2));
  const source = await scratch.finish();
  assert.deepEqual(await readFuseDirectory(memory, "/"), []);
  await core.write!(created!.ino, created!.fh, 0n, Uint8Array.of(2));
  await assert.rejects(source.read(0, 1), /changed/);
  await scratch.close();
  await factory.close();
  await scope.close();
});

test("ZIP metadata factory cleanup drains late staging acquisition", async () => {
  const memory = createMemoryFuseFileSystem();
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const core = memory;
  const fs: FuseFileSystem = { ...core, async createAnonymous(...args) {
    const created = await core.createAnonymous!(...args);
    enter(); await held;
    return created;
  } };
  const scope = fixture(fs);
  const factory = createZipScratchFactory(scope, "/");
  const scratch = await factory();
  const pending = scratch.append(Uint8Array.of(1, 2)).catch(error => error);
  await entered;
  let settled = false;
  const closing = factory.close().then(() => { settled = true; });
  await setImmediate();
  assert.equal(settled, false);
  release(); await pending; await closing;
  assert.deepEqual(await readFuseDirectory(memory, "/"), []);
  await scope.close();
});


test("ZIP scratch run creation does not invalidate a streaming source directory", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Uint8Array.of(1));
  await writeFuseFile(fs, "/.zip-metadata-user", Uint8Array.of(2));
  await writeFuseFile(fs, "/last", Uint8Array.of(3));
  const scope = fixture(fs);
  const factory = createZipScratchFactory(scope, "/");
  await factory.initialize();
  const seen: string[] = [];
  for await (const entry of iterateFuseDirectory(fs, "/")) {
    seen.push(new TextDecoder().decode(entry.name));
    const run = await factory();
    await run.append(Uint8Array.of(4));
    await run.finish();
    await run.close();
  }
  assert.deepEqual(seen.sort(), [".zip-metadata-user", "first", "last"]);
  await factory.close();
  await scope.close();
});


test("ZIP metadata overhead is independent of the archive byte limit", async () => {
  const fs = createMemoryFuseFileSystem();
  const scope = fixture(fs, [], 1024);
  const factory = createZipScratchFactory(scope, "/");
  try {
    const run = await factory();
    await assert.rejects(run.append({ length: Number.MAX_SAFE_INTEGER + 1 } as Uint8Array), /overflow/);
    await run.append(new Uint8Array(2049).fill(7));
    const source = await run.finish();
    assert.equal(source.size, 2049);
    assert.deepEqual(await source.read(2040, 9), new Uint8Array(9).fill(7));
  } finally { await factory.close(); await scope.close(); }
});
