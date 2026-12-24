import { linkFusePath, readFuseDirectory, readFuseFile, removeFusePath, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { defaultStorageCacheBytes, PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import { createXmllintCommand } from "./index.js";
import { XmlFileOutput } from "./file-output.js";

test("XML file output inherits the shared cache byte budget and spills only beyond it", async t => {
  const fs = createMemoryFuseFileSystem();
  const opened = fs.createAnonymous = t.mock.fn(fs.createAnonymous!);
  const released = t.mock.method(fs, "release");
  const output = new XmlFileOutput({ fs, cwd: "/", env: {}, signal: new AbortController().signal } as CommandContext, "/target");
  const bytes = new Uint8Array(defaultStorageCacheBytes - 8).fill(37);
  try {
    await output.write(bytes);
    assert.equal(opened.mock.callCount(), 0, "output fits the shared cache, including its reserved pointer");
    await output.write(new Uint8Array([42]));
    assert.equal(opened.mock.callCount(), 1, "the next page spills through the caller filesystem");
    await output.finish();
    const result = await readFuseFile(fs, "/target");
    assert.deepEqual(result.subarray(0, -1), bytes);
    assert.equal(result.at(-1), 42);
  } finally { await output.close(); }
  const backing = await opened.mock.calls[0]!.result;
  assert.ok(backing);
  assert.equal(released.mock.calls.filter(call => call.arguments[0] === backing.ino && call.arguments[1] === backing.fh).length, 1);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
});

for (const scenario of ["success", "cancel", "spill-error"] as const)
test(`XML file output respects a small explicit storage budget and cleans up (${scenario})`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("output interrupted");
  await writeFuseFile(fs, "/target", new TextEncoder().encode("original"));
  const opened = fs.createAnonymous = t.mock.fn(fs.createAnonymous!), released = t.mock.method(fs, "release");
  const write = fs.write!;
  fs.write = async (...args: Parameters<typeof write>) => {
    if (scenario === "cancel") { controller.abort(failure); throw failure; }
    if (scenario === "spill-error") throw failure;
    return write(...args);
  };
  const stores = new Set<PagedStorage>(), allocate = PagedStorage.prototype.allocate;
  // Constrain real eviction in the test without adding a command tuning option.
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    stores.add(this); Reflect.set(this, "maxPages", 1);
    return allocate.call(this, length);
  });
  const output = new XmlFileOutput({ fs, cwd: "/", env: {}, signal: controller.signal } as CommandContext, "/target");
  const bytes = new Uint8Array(3 * 16384).fill(37);
  try {
    if (scenario === "success") {
      await output.write(bytes);
      for (const storage of stores) assert.equal(Reflect.get(storage, "pages").size, 1);
      await output.finish();
      assert.deepEqual(await readFuseFile(fs, "/target"), bytes);
    } else {
      await assert.rejects(output.write(bytes), error => error === failure);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "original");
    }
  } finally { await output.close(); }
  assert.equal(opened.mock.callCount(), 1);
  const backing = await opened.mock.calls[0]!.result;
  assert.ok(backing);
  assert.equal(released.mock.calls.filter(call => call.arguments[0] === backing.ino).length, 1);
  for (const storage of stores) assert.equal(Reflect.get(storage, "pages").size, 0);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
});

test("XML output follows a dangling final symlink and preserves its binding", async () => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, "/created", "/alias");
  const context = { fs: fs, cwd: "/", env: {}, signal: new AbortController().signal } as CommandContext;
  const output = new XmlFileOutput(context, "/alias");
  try { await output.write(new TextEncoder().encode("<r/>")); await output.finish(); }
  finally { await output.close(); }
  assert.equal(await readlinkFusePath(fs, "/alias"), "/created");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/created")), "<r/>");
});

test("XML output rejects identity replacement before generation when the inode cannot preserve hardlinks", async () => {
  const fs = createMemoryFuseFileSystem(), core = fs;
  await writeFuseFile(fs, "/target", new TextEncoder().encode("original"));
  const view = { ...core,
    async lookup(...args: Parameters<typeof core.lookup>) { const entry = await core.lookup(...args); return { ...entry, attr: { ...entry.attr, preserveIdentityPublication: false } }; },
  };
  const output = new XmlFileOutput({ fs: view, cwd: "/", env: {}, signal: new AbortController().signal } as CommandContext, "/target");
  try { await assert.rejects(output.write(new TextEncoder().encode("changed")), { code: "ENOTSUP" }); }
  finally { await output.close(); }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "original");
});

for (const scenario of ["success", "cancel", "write", "limit", "replace", "finish", "publish", "acquire-cancel"] as const)
test(`XML file output streams through anonymous retained storage (${scenario})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("output interrupted");
  const core = fs;
  const encoder = new TextEncoder();
  await writeFuseFile(fs, "/target", encoder.encode("original"));
  await linkFusePath(fs, "/target", "/hardlink");
  await symlinkFusePath(fs, "/target", "/alias");
  const original = await statFusePath(fs, "/target");
  let writes = 0, outstanding = 0, published = 0;
  const injected = { ...core,
    async createAnonymous(...args: Parameters<NonNullable<typeof core.createAnonymous>>) {
      const created = await core.createAnonymous!(...args);
      if (scenario === "acquire-cancel") controller.abort(failure);
      return created;
    },
    async write(...args: Parameters<NonNullable<typeof core.write>>) {
      assert.ok(args[3].length <= 16384); assert.equal(++outstanding, 1);
      try {
        await Promise.resolve(); writes++;
        if (scenario === "write") throw failure;
        if (scenario === "cancel") { controller.abort(failure); await new Promise<void>(resolve => setImmediate(resolve)); }
        return await core.write!(...args);
      } finally { outstanding--; }
    },
    async release(...args: Parameters<typeof core.release>) {
      assert.equal(outstanding, 0, "retire only after the active write settles"); await core.release(...args);
    },
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
      if (scenario === "publish") throw failure;
      if (scenario === "replace") { await removeFusePath(fs, "/alias"); await symlinkFusePath(fs, "/hardlink", "/alias"); }
      const source = args[2];
      const result = await core.publish!(args[0], args[1], {
        async *[Symbol.asyncIterator]() { for await (const bytes of source) yield bytes; if (scenario === "finish") throw failure; }
      }, args[3]);
      published++; return result;
    },
  };
  const input = encoder.encode(`<x>${"a".repeat(16384)}</x>`);
  const context: CommandContext = { command: "xmllint", ...createCommandArguments(["--output", "/alias"]),
    fs: injected, cwd: "/", env: {}, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() { yield encoder.encode("<r>"); for (let i = 0; i < 80; i++) yield input; yield encoder.encode("</r>"); } },
    stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write() {} },
  };
  const result = Promise.resolve(createXmllintCommand({ limits: scenario === "limit" ? { maxOutputBytes: 40000 } : {} }).execute(context));
  if (["cancel", "write", "finish", "publish", "acquire-cancel"].includes(scenario)) await assert.rejects(result, error => error === failure);
  else assert.equal((await result).exitCode, scenario === "success" ? 0 : scenario === "limit" ? 5 : 6);
  assert.equal(outstanding, 0);
  assert.ok(scenario === "acquire-cancel" ? writes === 0 : writes > 0, "generated output must use retained storage writes");
  const target = await readFuseFile(fs, "/target");
  if (scenario === "success") {
    assert.ok(target.length > 1024 * 1024);
    assert.deepEqual(await readFuseFile(fs, "/hardlink"), target);
    assert.equal((await statFusePath(fs, "/target")).ino, original.ino);
    assert.equal(published, 1);
  } else assert.equal(new TextDecoder().decode(target), "original");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["alias", "hardlink", "target"]);
});

for (const scenario of ["success", "limit", "spill-error", "shell-limit"] as const)
test(`XML file output replays bounded caller-backed pages before atomic publication (${scenario})`, async t => {
  const allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    Reflect.set(this, "maxPages", 2);
    const cache = Reflect.get(this, "cache");
    if (cache) Reflect.set(cache, "maxPages", 2);
    return allocate.call(this, length);
  });
  const fs = createMemoryFuseFileSystem(), encoder = new TextEncoder(), failure = new Error("spill failed");
  const core = fs;
  await writeFuseFile(fs, "/target", encoder.encode("original"));
  let spilled = 0, published = 0, outstanding = 0;
  const injected = { ...core,
    async write(...args: Parameters<NonNullable<typeof core.write>>) {
      assert.ok(args[3].length <= 16384); spilled += args[3].length;
      if (scenario === "spill-error") throw failure;
      return core.write!(...args);
    },
    async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
      const source = args[2];
      const result = await core.publish!(args[0], args[1], {
        async *[Symbol.asyncIterator]() { for await (const bytes of source) {
          assert.ok(bytes.length <= 16384); assert.equal(++outstanding, 1);
          try { await Promise.resolve(); yield bytes; } finally { outstanding--; }
        } }
      }, args[3]);
      published++; return result;
    },
  };
  const cleanups: (() => void | Promise<void>)[] = [];
  const registerCleanup = (cleanup: () => void | Promise<void>): void => { cleanups.push(cleanup); };
  let admitted = 0;
  bindFileOutputBudget({ registerCleanup }, sink => ({ async write(bytes) {
    if (scenario === "shell-limit" && admitted + bytes.length > 100000) throw failure;
    admitted += bytes.length; await sink.write(bytes);
  } }));
  const result = Promise.resolve(createXmllintCommand({ limits: scenario === "limit" ? { maxOutputBytes: 100000 } : {} }).execute({
    registerCleanup,
    command: "xmllint", ...createCommandArguments(["--output", "/target"]), cwd: "/", env: {}, fs: injected,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {
      yield encoder.encode("<r>"); const bytes = encoder.encode(`<x>${"a".repeat(16384)}</x>`);
      for (let index = 0; index < 20; index++) yield bytes;
      yield encoder.encode("</r>");
    } }, stdout: { async write() { assert.fail(); } }, stderr: { async write() {} },
  }));
  if (scenario === "spill-error" || scenario === "shell-limit") await assert.rejects(result, error => error === failure);
  else if (scenario === "success") { assert.equal((await result).exitCode, 0); assert.equal(admitted, Number((await statFusePath(fs, "/target")).size)); }
  else assert.equal((await result).exitCode, 5);
  for (const cleanup of cleanups.reverse()) await cleanup();
  assert.ok(spilled >= 16384);
  assert.equal(outstanding, 0);
  assert.equal(published, scenario === "success" ? 1 : 0);
  if (scenario === "success") assert.ok((await readFuseFile(fs, "/target")).length > 300000);
  else assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), "original");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["target"]);
});

test("compressed output charges the published bytes to the caller", async () => {
  const fs = createMemoryFuseFileSystem();
  let counted = 0;
  const context = { fs, cwd: "/", env: {}, signal: new AbortController().signal,
    registerCleanup() {} } as unknown as CommandContext;
  bindFileOutputBudget(context, sink => ({ async write(bytes) { counted += bytes.length; await sink.write(bytes); } }));
  const output = new XmlFileOutput(context, "/target");
  try {
    await output.write(new TextEncoder().encode("x".repeat(4096)));
    await output.finish(true);
    assert.equal(counted, (await readFuseFile(fs, "/target")).length);
  } finally { await output.close(); }
});
