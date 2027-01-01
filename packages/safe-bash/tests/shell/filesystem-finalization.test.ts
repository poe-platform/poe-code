import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, createReadOnlyFuseFileSystem, createQuotaFuseFileSystem, readFuseFile, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import type { CommandContext } from "../../src/contracts/command.js";

const bytes = new TextEncoder().encode("receipt");

test("filesystem finalization revokes escaped authority and drains an unawaited callback", async () => {
  const fs = createMemoryFuseFileSystem();
  let enter!: () => void, unblock!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const release = new Promise<void>(resolve => { unblock = resolve; });
  let escaped: FuseFileSystem | undefined, finalize: CommandContext["finalizeFileSystem"];
  const shell = new Shell({ fs, env: {} });
  shell.register({ name: "settle", async execute(context) {
    finalize = context.finalizeFileSystem;
    assert.ok(finalize);
    void finalize(context.fs, async finalizing => {
      escaped = finalizing;
      enter();
      await release;
      await writeFuseFile(finalizing, "/receipt", bytes);
    });
    return { exitCode: 0 };
  } });
  try {
    let completed = false;
    const running = shell.exec("settle").then(result => { completed = true; return result; });
    const ready = await Promise.race([entered.then(() => true), running.then(() => false)]);
    assert.ok(ready, "finalization callback must run");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(completed, false);
    unblock();
    assert.equal((await running).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/receipt"), bytes);
    await assert.rejects(writeFuseFile(escaped!, "/late", bytes));
    await assert.rejects(finalize!(fs, async () => {}), /closed/i);
  } finally { unblock(); await shell.dispose(); await fs.destroy(); }
});

for (const policy of ["readonly", "quota", "operations", "path"] as const) {
  test(`filesystem finalization retains ${policy} policy after caller cancellation`, async () => {
    const backing = createMemoryFuseFileSystem();
    const fs = policy === "readonly" ? createReadOnlyFuseFileSystem(backing)
      : policy === "quota" ? createQuotaFuseFileSystem(backing, { maxBytes: 1 }) : backing;
    const controller = new AbortController(), cancelled = new Error("cancelled");
    let failure: unknown;
    const shell = new Shell({ fs, env: {}, limits: policy === "operations" ? { maxFileSystemOperations: 1 }
      : policy === "path" ? { maxPathnameComponents: 1 } : {} });
    shell.register({ name: "settle", async execute(context) {
      const finalize = context.finalizeFileSystem!, invocationFs = context.fs;
      controller.abort(cancelled);
      try { await finalize(invocationFs, finalizing => writeFuseFile(finalizing, policy === "path" ? "/a/b" : "/receipt", bytes)); }
      catch (error) { failure = error; }
      return { exitCode: 0 };
    } });
    try {
      await assert.rejects(shell.exec("settle", { signal: controller.signal }));
      assert.ok(failure, "finalization must reject the filesystem policy violation");
      assert.notEqual(failure, cancelled);
      if (policy === "operations") assert.match(String(failure), /maxFileSystemOperations/);
      else if (policy === "readonly") assert.equal((failure as { code: string }).code, "EROFS");
      else if (policy === "quota") assert.match(String(failure), /quota|ENOSPC|EDQUOT/i);
      else assert.equal((failure as { code: string }).code, "ENAMETOOLONG");
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

test("registered cleanup can finalize after cancellation and shutdown waits for it", async () => {
  const fs = createMemoryFuseFileSystem();
  let enter!: () => void, unblock!: () => void, clean!: () => void;
  const ready = new Promise<void>(resolve => { enter = resolve; });
  const release = new Promise<void>(resolve => { unblock = resolve; });
  const cleaning = new Promise<void>(resolve => { clean = resolve; });
  const shell = new Shell({ fs, env: {} });
  let finalize: CommandContext["finalizeFileSystem"];
  shell.register({ name: "settle", async execute(context) {
    finalize = context.finalizeFileSystem;
    context.registerCleanup!(async () => {
      clean();
      await release;
      await finalize!(context.fs, finalizing => writeFuseFile(finalizing, "/receipt", bytes));
    });
    enter();
    await new Promise<void>(resolve => context.signal.addEventListener("abort", () => resolve(), { once: true }));
    return { exitCode: 0 };
  } });
  try {
    const running = shell.exec("settle").catch(error => error);
    await ready;
    let disposed = false;
    const disposal = shell.dispose().then(() => { disposed = true; });
    await cleaning;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(disposed, false);
    unblock();
    await disposal;
    await running;
    assert.deepEqual(await readFuseFile(fs, "/receipt"), bytes);
    await assert.rejects(finalize!(fs, async () => {}), /closed/i);
  } finally { unblock(); await shell.dispose(); await fs.destroy(); }
});

test("filesystem finalization uses the invocation filesystem and creation mask", async () => {
  const original = createMemoryFuseFileSystem(), invoked = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: original, env: {} });
  shell.register({ name: "settle", async execute(context) {
    await context.finalizeFileSystem!(context.fs, finalizing => writeFuseFile(finalizing, "/receipt", bytes));
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("umask 077; settle", { fs: invoked });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(invoked, "/receipt"), bytes);
    const { statFusePath } = await import("@poe-code/safe-fs/core");
    const mode = (await statFusePath(invoked, "/receipt")).mode;
    assert.ok(mode !== undefined);
    assert.equal(mode & 0o777, 0o600);
    await assert.rejects(readFuseFile(original, "/receipt"), { code: "ENOENT" });
  } finally { await shell.dispose(); await original.destroy(); await invoked.destroy(); }
});

test("a forwarded narrower filesystem cannot finalize through broader invocation authority", async () => {
  const backing = createMemoryFuseFileSystem(), restricted = createReadOnlyFuseFileSystem(backing);
  const shell = new Shell({ fs: backing, env: {} });
  let rejected = false;
  shell.register({ name: "settle", async execute(context) {
    const forwarded = { ...context, fs: restricted };
    try { await forwarded.finalizeFileSystem!(forwarded.fs, finalizing => writeFuseFile(finalizing, "/escaped", bytes)); }
    catch { rejected = true; }
    return { exitCode: 0 };
  } });
  try {
    assert.equal((await shell.exec("settle")).exitCode, 0);
    assert.equal(rejected, true);
    await assert.rejects(readFuseFile(backing, "/escaped"), { code: "ENOENT" });
  } finally { await shell.dispose(); await restricted.destroy(); await backing.destroy(); }
});

test("commands that do not request filesystem finalization retain lazy filesystem scopes", async () => {
  const { Runtime } = await import("../../src/shell/runtime.js");
  await import("../../src/shell/sync-extra-evaluators.js");
  const original = Runtime.prototype.getContextFsFor;
  let calls = 0;
  Runtime.prototype.getContextFsFor = function (...args) { calls++; return original.apply(this, args); };
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, env: {} });
  shell.register({ name: "slow", execute: () => ({ exitCode: 0 }) });
  shell.use({ name: "lazy", setup(host) { host.commands.register({ name: "fast", execute: () => ({ exitCode: 0 }) }); } });
  try {
    assert.equal((await shell.exec("slow; fast")).exitCode, 0);
    assert.equal(calls, 0);
  } finally { Runtime.prototype.getContextFsFor = original; await shell.dispose(); await fs.destroy(); }
});

for (const limited of [false, true]) {
  test(`filesystem finalization retains redirected descriptors and output budgets, limited=${limited}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, env: {}, limits: limited ? { maxOutputBytes: 2 } : {} });
    shell.register({ name: "settle", async execute(context) {
      await context.finalizeFileSystem!(context.fs, finalizing => writeFuseFile(finalizing, "/dev/fd/1", bytes));
      return { exitCode: 0 };
    } });
    try {
      if (limited) await assert.rejects(shell.exec("settle > /output"), /maxOutputBytes/);
      else {
        const result = await shell.exec("settle > /output");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(await readFuseFile(fs, "/output"), bytes);
      }
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

test("an unawaited finalization rejection is observed while its scope drains", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, env: {} });
  const unhandled: unknown[] = [];
  const observe = (error: unknown) => { unhandled.push(error); };
  process.on("unhandledRejection", observe);
  shell.register({ name: "settle", execute(context) {
    void context.finalizeFileSystem!(context.fs, async () => { throw new Error("receipt write failed"); });
    return { exitCode: 0 };
  } });
  try {
    assert.equal((await shell.exec("settle")).exitCode, 0);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally { process.off("unhandledRejection", observe); await shell.dispose(); await fs.destroy(); }
});

test("replacing context.fs before acquiring the lazy finalizer cannot broaden authority", async () => {
  const backing = createMemoryFuseFileSystem(), restricted = createReadOnlyFuseFileSystem(backing);
  const shell = new Shell({ fs: backing, env: {} });
  let rejected = false;
  shell.register({ name: "settle", async execute(context) {
    Object.assign(context, { fs: restricted });
    await assert.rejects(writeFuseFile(context.fs, "/ordinary", bytes), { code: "EROFS" });
    try { await context.finalizeFileSystem!(context.fs, finalizing => writeFuseFile(finalizing, "/escaped", bytes)); }
    catch { rejected = true; }
    return { exitCode: 0 };
  } });
  try {
    assert.equal((await shell.exec("settle")).exitCode, 0);
    assert.equal(rejected, true);
    await assert.rejects(readFuseFile(backing, "/escaped"), { code: "ENOENT" });
  } finally { await shell.dispose(); await restricted.destroy(); await backing.destroy(); }
});
