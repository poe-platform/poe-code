import { readFuseDirectory } from "@poe-code/safe-fs/core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import type { FuseCreatedEntry } from "@poe-code/safe-fs/runtime-core";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createBody } from "./body.js";
import { type CurlArguments } from "./args.js";
import { defaultNetworkLimits } from "./types.js";

test("stdin replay uses caller staging beyond the buffer quota and cleans up", async () => {
 const backing = createMemoryFuseFileSystem();
 let staged = 0;
 let outstanding = 0;
 let peak = 0;
 const core = backing;
 const fs: FuseFileSystem = { ...core,
  async createAnonymous(...args) { staged++; return core.createAnonymous!(...args); },
  async write(...args) {
   const bytes = args[3];
   outstanding += bytes.length;
   peak = Math.max(peak, outstanding);
   await Promise.resolve();
   const count = await core.write!(...args);
   outstanding -= bytes.length;
   return count;
  },
 };
 const signal = new AbortController().signal;
 const stdin = async function* () {
  const reused = new Uint8Array(32768);
  for (let i = 0; i < 16; i++) { reused.fill(i); yield reused; }
 };
 const context: CommandContext = { fs, cwd: "/", stdin: stdin(), signal, command: "curl", args: [], env: {}, stdout: { async write() {} }, stderr: { async write() {} } };
 const body = createBody(context, { data: [], upload: "-" } as unknown as CurlArguments,
  { ...defaultNetworkLimits, maxBufferBytes: 1024 })!;
 for (let attempt = 0; attempt < 3; attempt++) {
  let position = 0;
  for await (const bytes of body.open(signal)) {
   assert.ok(bytes.length <= 16384);
   for (const byte of bytes) assert.equal(byte, Math.floor(position++ / 32768));
   bytes.fill(255);
  }
  assert.equal(position, 16 * 32768);
 }
 assert.equal(staged, 1);
 assert.ok(peak > 0 && peak <= 16384);
 await body.close();
 assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});

function request(fs: CommandContext["fs"], signal = new AbortController().signal) {
 const context: CommandContext = { fs, cwd: "/", signal, stdin: (async function* () { yield new Uint8Array(32768).fill(42); })(), command: "curl", args: [], env: {}, stdout: { async write() {} }, stderr: { async write() {} } };
 return createBody(context, { data: [], upload: "-" } as unknown as CurlArguments, defaultNetworkLimits)!;
}

test("large stdin replay yields to cancellation and releases staging", async () => {
 const fs = createMemoryFuseFileSystem();
 const signal = new AbortController().signal;
 const stdin = async function* () {
  const chunk = new Uint8Array(16384);
  for (let i = 0; i < 512; i++) yield chunk;
 };
 const context: CommandContext = { fs: fs, cwd: "/", signal, stdin: stdin(), command: "curl", args: [], env: {}, stdout: { async write() {} }, stderr: { async write() {} } };
 const body = createBody(context, { data: [], upload: "-" } as unknown as CurlArguments, defaultNetworkLimits)!;
 const controller = new AbortController();
 const reason = new Error("replay cancelled");
 let consumed = 0;
 let scheduled: ReturnType<typeof setImmediate> | undefined;
 try {
  for await (const bytes of body.open(signal)) consumed += bytes.length;
  assert.equal(consumed, 8 * 1024 * 1024);
  consumed = 0;
  scheduled = setImmediate(() => controller.abort(reason));
  await assert.rejects(async () => {
   for await (const bytes of body.open(controller.signal)) consumed += bytes.length;
  }, error => error === reason);
  assert.ok(consumed > 0 && consumed < 8 * 1024 * 1024);
 } finally {
  if (scheduled !== undefined) clearImmediate(scheduled);
  await body.close();
 }
 assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("upload lifetime preserves caller budget checkpoints", async () => {
 const fs = createMemoryFuseFileSystem();
 const signal = new AbortController().signal;
 const exhausted = new Error("upload budget exhausted");
 registerYieldCheckpoint(signal, () => { throw exhausted; });
 const stdin = async function* () {
  for (let i = 0; i < 256; i++) yield new Uint8Array([42]);
 };
 const context: CommandContext = { fs: fs, cwd: "/", signal, stdin: stdin(), command: "curl", args: [], env: {}, stdout: { async write() {} }, stderr: { async write() {} } };
 const body = createBody(context, { data: [], upload: "-" } as unknown as CurlArguments, defaultNetworkLimits)!;
 try {
  await assert.rejects(async () => {
   for await (const bytes of body.open(signal)) void bytes;
  }, error => error === exhausted);
 } finally { await body.close(); }
 assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const failure of ["write", "finish", "read", "identity"] as const) {
 test(`replay ${failure} failure preserves first upload and cleans caller staging`, async () => {
  const backing = createMemoryFuseFileSystem();
  const core = backing;
  let replaying = false, written = false;
  const fs: FuseFileSystem = { ...core,
   async write(...args) {
    if (failure === "write") throw new Error("write failed");
    written = true;
    return core.write!(...args);
   },
   async getattr(...args) {
    if (failure === "finish" && args[1] !== undefined && written) throw new Error("metadata sealing failed");
    const stat = await core.getattr(...args);
    if (failure === "identity" && replaying && args[1] !== undefined) {
     const { revision: ignoredRevision, ...changed } = stat;
     return changed;
    }
    return stat;
   },
   async read(...args) {
    if (failure === "read") throw new Error("read failed");
    return core.read(...args);
   },
  };
  const body = request(fs);
  let bytes = 0;
  for await (const chunk of body.open(new AbortController().signal)) bytes += chunk.length;
  assert.equal(bytes, 32768);
  replaying = true;
  await assert.rejects(async () => { for await (const chunk of body.open(new AbortController().signal)) void chunk; }, { exitCode: 65 });
  await body.close();
  await body.close();
  assert.deepEqual(await readFuseDirectory(backing, "/"), []);
 });
}

test("partial stdin cannot replay and cancellation removes staging", async () => {
 const fs = createMemoryFuseFileSystem();
 const controller = new AbortController();
 const body = request(fs, controller.signal);
 const iterator = body.open(controller.signal)[Symbol.asyncIterator]();
 await iterator.next();
 await iterator.return?.();
 await assert.rejects(body.open(controller.signal)[Symbol.asyncIterator]().next(), { exitCode: 65 });
 controller.abort(new Error("cancelled"));
 await assert.rejects(body.open(controller.signal)[Symbol.asyncIterator]().next(), /cancelled/);
 await body.close();
 assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("closing an upload suspended at a yield releases its staging", async () => {
 const fs = createMemoryFuseFileSystem();
 const body = request(fs);
 const iterator = body.open(new AbortController().signal)[Symbol.asyncIterator]();
 await iterator.next();
 await body.close();
 assert.deepEqual(await readFuseDirectory(fs, "/"), []);
 assert.equal((await iterator.next()).done, true);
});

test("large generated replay has bounded outstanding bytes without RAM payload storage", async () => {
 const backing = createMemoryFuseFileSystem();
 let storedBytes = 0, outstanding = 0, peak = 0, reads = 0;
 const core = backing;
 let stage: FuseCreatedEntry;
 const fs: FuseFileSystem = { ...core,
  async createAnonymous(...args) { return stage = await core.createAnonymous!(...args); },
  async write(_ino, _fh, _position, bytes) {
   outstanding += bytes.length;
   peak = Math.max(peak, outstanding);
   assert.ok(bytes.length <= 16384);
   assert.ok(bytes.every(byte => byte === 42));
   await new Promise<void>(resolve => queueMicrotask(resolve));
   storedBytes += bytes.length;
   outstanding -= bytes.length;
   return bytes.length;
  },
  async getattr(...args) {
   const stat = await core.getattr(...args);
   return args[1] === undefined ? stat : { ...stat, size: BigInt(storedBytes) };
  },
  async read(_ino, _fh, _position, length) { reads++; assert.ok(length <= 16384); return new Uint8Array(length).fill(42); },
 };
 const signal = new AbortController().signal;
 const stdin = async function* () { const reused = new Uint8Array(32768).fill(42); for (let i = 0; i < 256; i++) yield reused; };
 const context: CommandContext = { fs, cwd: "/", signal, stdin: stdin(), command: "curl", args: [], env: {}, stdout: { async write() {} }, stderr: { async write() {} } };
 const body = createBody(context, { data: [], upload: "-" } as unknown as CurlArguments, defaultNetworkLimits)!;
 for (let attempt = 0; attempt < 2; attempt++) {
  let consumed = 0;
  for await (const bytes of body.open(signal)) { consumed += bytes.length; await Promise.resolve(); }
  assert.equal(consumed, 8 * 1024 * 1024);
 }
 assert.equal((await core.getattr(stage!.ino, stage!.fh)).size, 0n, "fixture must not retain payload bytes in RAM");
 assert.equal(storedBytes, 8 * 1024 * 1024);
 assert.equal(peak, 16384);
 assert.equal(outstanding, 0);
 assert.equal(reads, 512);
 await body.close();
 assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});
