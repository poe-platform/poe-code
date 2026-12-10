import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError } from "@poe-code/safe-fs";
import type { InvocationCleanup } from "../../src/contracts/command.js";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import { bindFileOutputBudget, writeFileOutputCounted, type CountedFileWrite } from "../../src/contracts/filesystem-output.js";
import { Shell } from "../../src/shell/shell.js";
import { ShellLimitError } from "../../src/shell/types.js";

function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(done => { resolve = done; });
  return { promise, resolve };
}

function owner() {
  const controller = new AbortController();
  const cleanups: InvocationCleanup[] = [];
  const memory = createMemoryFuseFileSystem(), fs = { ...memory };
  return { fs, memory, controller, signal: controller.signal, cleanups,
    registerCleanup(cleanup: InvocationCleanup) { cleanups.push(cleanup); } };
}

function ledger(limit: number) {
  let used = 0;
  const counted: CountedFileWrite = async (chunk, write) => {
    if (chunk.length > limit - used) throw new FsError("EFBIG");
    used += chunk.length;
    const count = await write();
    used -= chunk.length - count;
    return count;
  };
  return { counted, used: () => used };
}

test("review: failing counted binding drains already admitted buffer work before settlement", async () => {
  const context = owner();
  const entered = deferred(), release = deferred();
  let writing: Promise<number> | undefined;
  let touched = false, settled = false;
  bindFileOutputBudget(context, sink => sink, async (_chunk, write) => {
    writing = write();
    void writing.catch(() => {});
    throw false;
  });
  const operation = writeFileOutputCounted(context, Uint8Array.of(1), async () => {
    entered.resolve();
    await release.promise;
    touched = true;
    return 1;
  });
  const checked = assert.rejects(operation, error => error === false);
  void operation.then(() => { settled = true; }, () => { settled = true; });
  try {
    await entered.promise;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(touched, false);
    assert.equal(settled, false, "a released caller buffer must not be touched by outstanding admitted work");
  } finally {
    release.resolve();
    await Promise.all([checked, writing]);
  }
});

test("review: a counted binding cannot invoke a saved writer after helper settlement", async () => {
  const context = owner();
  let saved: (() => Promise<number>) | undefined;
  let calls = 0;
  bindFileOutputBudget(context, sink => sink, async (_chunk, write) => { saved = write; throw 0; });
  await assert.rejects(writeFileOutputCounted(context, Uint8Array.of(1), async () => { calls++; return 1; }), error => error === 0);
  assert.ok(saved);
  await assert.rejects(saved);
  assert.equal(calls, 0);
});


test("registered cleanup can seal native acquisition before any filesystem call", async () => {
  const context = owner();
  let acquired = 0, inspected = 0, closing: Promise<void> | undefined;
  context.fs.getattr = async () => { inspected++; throw new Error("unexpected inspection"); };
  context.fs.create = async () => { acquired++; throw new Error("unexpected creation"); };
  await assert.rejects(openCommandFile({ ...context, registerCleanup(cleanup) {
    context.cleanups.push(cleanup); closing = Promise.resolve(cleanup());
  } }, "/file", { access: "write", flag: "wx" }), { code: "EBADF" });
  await closing;
  assert.equal(acquired, 0); assert.equal(inspected, 0);
  assert.deepEqual(await readFuseDirectory(context.memory, "/"), []);
});
test("late native acquisition drains release when cleanup seals admission", async () => {
  const context = owner(), create = context.fs.create!, release = context.fs.release;
  const started = deferred(), delivered = deferred(), entered = deferred(), retired = deferred();
  let releases = 0, settled = false;
  context.fs.create = async (...args) => { const result = await create(...args); started.resolve(); await delivered.promise; return result; };
  context.fs.release = async (...args) => { releases++; entered.resolve(); await retired.promise; await release(...args); };
  const opening = openCommandFile(context, "/file", { access: "readwrite", flag: "wx" });
  const checked = assert.rejects(opening, { code: "EBADF" });
  void checked.then(() => { settled = true; });
  await started.promise;
  const cleanup = Promise.resolve(context.cleanups[0]!());
  delivered.resolve(); await entered.promise;
  assert.equal(settled, false);
  retired.resolve(); await Promise.all([cleanup, checked]);
  assert.equal(releases, 1);
});
test("two native descriptors share a partial-count budget without filling writes", async () => {
  const context = owner(), budget = ledger(3), write = context.fs.write!;
  bindFileOutputBudget(context, sink => sink, budget.counted);
  context.fs.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 1), options);
  const first = await openCommandFile(context, "/first", { access: "write", flag: "wx" });
  const second = await openCommandFile(context, "/second", { access: "write", flag: "wx" });
  assert.equal(await first.write(0n, Uint8Array.of(1, 2, 3)), 1);
  assert.equal(await second.write(0n, Uint8Array.of(4, 5)), 1);
  assert.equal(await first.write(1n, Uint8Array.of(6)), 1);
  await assert.rejects(second.write(1n, Uint8Array.of(7)), { code: "EFBIG" });
  await Promise.all([first.release(), second.release()]);
  assert.equal(budget.used(), 3);
  assert.deepEqual(await readFuseFile(context.memory, "/first"), Uint8Array.of(1, 6));
  assert.deepEqual(await readFuseFile(context.memory, "/second"), Uint8Array.of(4));
});
for (const outcome of ["invalid", "unknown"] as const) test(`native ${outcome} write does not refund its reservation`, async () => {
  const context = owner(), budget = ledger(2);
  bindFileOutputBudget(context, sink => sink, budget.counted);
  context.fs.write = async () => { if (outcome === "unknown") throw false; return 3; };
  const descriptor = await openCommandFile(context, "/out", { access: "write", flag: "wx" });
  await assert.rejects(descriptor.write(0n, Uint8Array.of(1, 2)), error => outcome === "unknown" ? error === false : error instanceof FsError && error.code === "EIO");
  assert.equal(budget.used(), 2);
  await descriptor.release();
});
test("queued native writes drain on release and skip cancelled dispatch", async () => {
  const context = owner(), entered = deferred(), complete = deferred(), local = new AbortController(), write = context.fs.write!;
  let calls = 0;
  context.fs.write = async (...args) => { calls++; if (calls === 1) { entered.resolve(); await complete.promise; } return write(...args); };
  const descriptor = await openCommandFile(context, "/out", { access: "write", flag: "wx" });
  const first = descriptor.write(0n, Uint8Array.of(1));
  await entered.promise;
  const second = descriptor.write(1n, Uint8Array.of(2), { signal: local.signal });
  const checked = assert.rejects(second, reason => reason === false);
  const third = descriptor.write(1n, Uint8Array.of(3));
  local.abort(false);
  const closing = descriptor.release();
  await assert.rejects(descriptor.getattr(), { code: "EBADF" });
  complete.resolve();
  await Promise.all([first, third, checked, closing]);
  assert.equal(calls, 2);
  assert.deepEqual(await readFuseFile(context.memory, "/out"), Uint8Array.of(1, 3));
});
for (const limit of [5, 6]) {
  test(`review: nested Shell invocations share counted files, stdout, and stderr at limit ${limit}`, async context => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs: fs, limits: { maxOutputBytes: limit } });
    context.after(() => shell.dispose());
    shell.register({ name: "review-leaf", async execute(command) {
      const descriptor = await openCommandFile(command, command.args[0]!, { access: "write", flag: "wx" });
      assert.equal(await descriptor.write(0n, Uint8Array.of(255)), 1);
      await command.stdout.write(Uint8Array.of(65));
      await command.stderr.write(Uint8Array.of(66));
      return { exitCode: 0 };
    } });
    shell.register({ name: "review-parent", async execute(command) {
      await command.invoke!("review-leaf", ["/first"]);
      return command.invoke!("review-leaf", ["/second"]);
    } });
    if (limit === 6) {
      const result = await shell.exec("review-parent");
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, "AA");
      assert.equal(result.stderr, "BB");
    } else await assert.rejects(shell.exec("review-parent"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.deepEqual(await readFuseFile(fs, "/first"), Uint8Array.of(255));
    assert.deepEqual(await readFuseFile(fs, "/second"), Uint8Array.of(255));
  });
}

test("root cancellation wins over native writer and release failures after partial effects", async () => {
  const context = owner(), write = context.fs.write!, release = context.fs.release;
  let releases = 0;
  context.fs.write = async (ino, fh, offset, bytes, options) => {
    await write(ino, fh, offset, bytes.subarray(0, 1), options);
    context.controller.abort(false); throw 0;
  };
  context.fs.release = async (...args) => { releases++; await release(...args); throw undefined; };
  const shell = new Shell({ fs: context.fs, limits: { maxOutputBytes: 3 } });
  shell.register({ name: "write", async execute(command) {
    const descriptor = await openCommandFile(command, "/out", { access: "write", flag: "wx" });
    await descriptor.write(0n, Uint8Array.of(255, 0, 128)); return { exitCode: 0 };
  } });
  try {
    await assert.rejects(shell.exec("write", { signal: context.signal }), error => error === false);
    assert.equal(releases, 1);
    assert.deepEqual(await readFuseFile(context.memory, "/out"), Uint8Array.of(255));
  } finally { await shell.dispose(); }
});
