import { writeFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { InputByteBudget } from "./io.js";

test("input budget counts cumulatively and retains a failure caught by operand probes", () => {
  const budget = new InputByteBudget(3);
  budget.charge(2);
  assert.throws(() => budget.charge(2), /input byte limit/);
  assert.throws(() => budget.assertOpen(), /input byte limit/);
});

test("input budget yields under frozen clocks and observes timer aborts", async () => {
  const controller = new AbortController();
  const original = Object.getOwnPropertyDescriptor(globalThis, "setImmediate");
  Object.defineProperty(globalThis, "setImmediate", { value: undefined, configurable: true });
  const now = Object.getOwnPropertyDescriptor(performance, "now");
  Object.defineProperty(performance, "now", { value: () => 0, configurable: true });
  try {
    const budget = new InputByteBudget(Infinity);
    const timer = setTimeout(() => controller.abort(new Error("timer abort")), 0);
    try {
      await assert.rejects(async () => {
        for await (const chunk of budget.read((async function* () {
          for (let i = 0; i < 10000; i++) yield new Uint8Array();
        })(), controller.signal)) void chunk;
      }, /timer abort/);
    } finally { clearTimeout(timer); }
  } finally {
    if (original) Object.defineProperty(globalThis, "setImmediate", original);
    if (now) Object.defineProperty(performance, "now", now);
    else Reflect.deleteProperty(performance, "now");
  }
});

import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { scopeFuseFileSystem, readFuseFile, openFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "./command.js";

test("command input budgeting never overrides methods on a scoped filesystem proxy", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/in", new Uint8Array([65]));
  const fs = new Proxy(memory, {
    set(target, property, value) { return Reflect.set(target, property, value, target); },
  });
  const originalRead = fs.read;
  await new InputByteBudget(1).run({
    command: "probe", args: createCommandArguments([]).args, cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), stdout: { write: async () => {} }, stderr: { write: async () => {} },
    signal: new AbortController().signal,
  }, async limited => {
    assert.equal(fs.read, originalRead);
    assert.deepEqual(await readFuseFile(limited.fs, "/in"), new Uint8Array([65]));
    return { exitCode: 0 };
  });
});


test("host input ceilings account retained reads together with buffered files and stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", Uint8Array.of(65, 66));
  const observed: number[] = [];
  const budget = new InputByteBudget(Infinity, { maxBytes: 5, check(total) {
    observed.push(total);
    if (total > 5) throw new Error("host input exceeded");
  } });
  await assert.rejects(budget.run({
    command: "probe", args: createCommandArguments([]).args, cwd: "/", env: {}, fs,
    stdin: (async function* () { yield Uint8Array.of(67, 68); })(),
    stdout: { write: async () => {} }, stderr: { write: async () => {} },
    signal: new AbortController().signal,
  }, async limited => {
    const handle = await openFuseFile(limited.fs, "/in", { flag: "r" });
    try { assert.deepEqual(await limited.fs.read(handle.ino, handle.fh, 0n, 2), Uint8Array.of(65, 66)); }
    finally { await handle.release(); }
    assert.deepEqual(await readFuseFile(limited.fs, "/in"), Uint8Array.of(65, 66));
    for await (const chunk of limited.stdin) void chunk;
    return { exitCode: 0 };
  }), /host input exceeded/);
  assert.deepEqual(observed, [2, 4, 4, 6]);
});

test("host budget failures survive command error handlers", async () => {
  const failure = new Error("host budget exceeded");
  const budget = new InputByteBudget(Infinity, { maxBytes: 0, check() { throw failure; } });
  assert.throws(() => budget.charge(1), error => error === failure);
  assert.throws(() => budget.assertOpen(), error => error === failure);
});

for (const reason of [false, null, new Error("cancelled")]) {
  test(`input budget preserves retained filesystem cleanup after abort: ${String(reason)}`, async () => {
    const memory = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const fs = scopeFuseFileSystem(memory, () => {}, controller.signal);
    let cleanupError: unknown;
    await assert.rejects(new InputByteBudget(1).run({
      command: "probe", args: createCommandArguments([]).args, cwd: "/", env: {}, fs,
      stdin: (async function* () {})(), stdout: { write: async () => {} }, stderr: { write: async () => {} },
      signal: controller.signal,
    }, async limited => {
      const created = await limited.fs.create!(limited.fs.root, new TextEncoder().encode("stage"), { flag: "wx", ownCleanup: true });
      assert.ok(created.cleanup);
      controller.abort(reason);
      try { await created.cleanup.remove(); } catch (error) { cleanupError = error; }
      return { exitCode: 0 };
    }), error => error === reason);
    assert.equal(cleanupError, undefined);
    await assert.rejects(statFusePath(memory, "/stage"), { code: "ENOENT" });
    await fs.destroy();
  });
}

for (const explicit of [false, true]) {
  test(`native input budgeting closes only its owned acquisitions (explicit destroy ${explicit})`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in", Uint8Array.of(65));
    const backing = fs;
    let released = 0, forgotten = 0;
    const instrumented = {
      ...backing,
      async release(...args: Parameters<typeof backing.release>) { released++; await backing.release(...args); },
      async forget(...args: Parameters<typeof backing.forget>) { forgotten += args[1]; await backing.forget(...args); },
      async destroy() { assert.fail("input budgeting destroyed its borrowed backend"); },
    };
    const other = await backing.lookup(backing.root, new TextEncoder().encode("in"));
    let savedRead: (() => Promise<Uint8Array>) | undefined;
    await new InputByteBudget(1).run({
      command: "probe", args: [], cwd: "/", env: {}, fs: instrumented, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    }, async limited => {
      const core = limited.fs;
      const entry = await core.lookup(core.root, new TextEncoder().encode("in"));
      const fh = await core.open(entry.ino);
      savedRead = () => core.read(entry.ino, fh, 0n, 1);
      assert.deepEqual(await savedRead(), Uint8Array.of(65));
      if (explicit) await core.destroy();
      return { exitCode: 0 };
    });
    assert.equal(released, 1);
    assert.equal(forgotten, 1);
    await assert.rejects(savedRead!(), { code: "EBADF" });
    assert.equal((await backing.getattr(other.ino)).size, 1n);
    await backing.forget(other.ino, 1);
  });
}

test("native input budgeting preserves an unmodified backend receiver", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", Uint8Array.of(65));
  await new InputByteBudget(1).run({
    command: "probe", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
  }, async limited => {
    const core = limited.fs;
    assert.ok(core);
    const entry = await core.lookup(core.root, new TextEncoder().encode("in"));
    const fh = await core.open(entry.ino);
    assert.deepEqual(await core.read(entry.ino, fh, 0n, 1), Uint8Array.of(65));
    return { exitCode: 0 };
  });
});

test("native input cleanup preserves a falsy initiating failure", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", Uint8Array.of(65));
  const backing = fs;
  const cleanupFailure = new Error("cleanup response lost");
  const instrumented = {
    ...backing,
    async release(...args: Parameters<typeof backing.release>) { await backing.release(...args); throw cleanupFailure; },
  };
  await assert.rejects(new InputByteBudget().run({
    command: "probe", args: [], cwd: "/", env: {}, fs: instrumented, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
  }, async limited => {
    const core = limited.fs;
    const entry = await core.lookup(core.root, new TextEncoder().encode("in"));
    await core.open(entry.ino);
    throw false;
  }), error => error === false);
});

for (const registered of [false, true]) test(`input budget drains nested filesystem owners before closing (registered ${registered})`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", Uint8Array.of(65));
  const callbacks: Array<() => void | Promise<void>> = [];
  let entered!: () => void;
  let finish!: () => void;
  const acquired = new Promise<void>(resolve => { entered = resolve; });
  const released = new Promise<void>(resolve => { finish = resolve; });
  let cleaned = 0;
  const work = new InputByteBudget().run({
    command: "probe", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
    ...(registered ? { registerCleanup: (close: () => void | Promise<void>) => { callbacks.push(close); } } : {}),
  }, async limited => {
    const child = scopeFuseFileSystem(limited.fs, () => {}, limited.signal);
    limited.registerCleanup?.(async () => { await child.destroy(); cleaned++; });
    const handle = await openFuseFile(child, "/in", { flag: "r" });
    limited.registerCleanup?.(async () => { await handle.release(); cleaned++; });
    entered();
    await released;
    return { exitCode: 0 };
  });
  await acquired;
  try { if (registered) await Promise.all(callbacks.map(close => close())); }
  finally { finish(); await work; }
  assert.equal(cleaned, 2);
  assert.deepEqual(await readFuseFile(fs, "/in"), Uint8Array.of(65));
});

for (const host of [false, true]) test(`native reads admit only remaining input plus one overflow byte (host ${host})`, async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/in", Uint8Array.of(65, 66));
  const sizes: number[] = [];
  const read = memory.read.bind(memory);
  memory.read = async (ino, handle, offset, maximum, controls) => {
    sizes.push(maximum);
    return read(ino, handle, offset, maximum, controls);
  };
  const failure = new Error("host input exceeded");
  const budget = new InputByteBudget(host ? Infinity : 3, host ? {
    maxBytes: 3, check(total) { if (total > 3) throw failure; },
  } : undefined);
  await assert.rejects(budget.run({
    command: "probe", args: [], cwd: "/", env: {}, fs: memory, signal: new AbortController().signal,
    stdin: (async function* () { yield Uint8Array.of(67, 68); })(),
    stdout: { async write() {} }, stderr: { async write() {} },
  }, async limited => {
    for await (const chunk of limited.stdin) void chunk;
    await readFuseFile(limited.fs, "/in");
    return { exitCode: 0 };
  }), error => host ? error === failure : error instanceof Error && error.message.includes("input byte limit"));
  assert.deepEqual(sizes, [2]);
});
