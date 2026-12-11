import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, FsError } from "@poe-code/safe-fs";
import { commandRuntimeIdentity, type InvocationCleanup } from "../../src/contracts/command.js";
import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function owner(failure?: { reason: unknown; wait?: Promise<void> }) {
  const memory = createMemoryFuseFileSystem(), native = memory, controller = new AbortController();
  const cleanups: InvocationCleanup[] = [], resource = { releases: 0 };
  const fs = { ...native, async release(...args: Parameters<typeof native.release>) {
    resource.releases++; await failure?.wait; await native.release(...args);
    if (failure) throw failure.reason;
  } };
  return { fs, memory, controller, signal: controller.signal, cleanups, resource,
    registerCleanup(cleanup: InvocationCleanup) { cleanups.push(cleanup); } };
}
for (const { reason, wrong } of [
  { reason: new FsError("EIO"), wrong: new FsError("EIO") }, { reason: false, wrong: 0 },
  { reason: undefined, wrong: null }, { reason: null, wrong: undefined }, { reason: "", wrong: false },
  { reason: 0, wrong: -0 }, { reason: -0, wrong: 0 }, { reason: NaN, wrong: undefined },
]) test(`acknowledgement requires the exact settled native release failure: ${String(reason)}/${Object.is(reason, -0)}`, async () => {
  const context = owner({ reason });
  const descriptor = await openCommandFile(context, "/output", { access: "write", flag: "wx" });
  assert.equal(descriptor.acknowledgeReleaseFailure(reason), false);
  const releasing = descriptor.release();
  assert.equal(descriptor.release(), releasing);
  await assert.rejects(releasing, error => Object.is(error, reason));
  assert.equal(descriptor.acknowledgeReleaseFailure(wrong), false);
  await assert.rejects(Promise.resolve().then(() => context.cleanups[0]!()), error => Object.is(error, reason));
  assert.equal(descriptor.acknowledgeReleaseFailure(reason), true);
  assert.equal(descriptor.acknowledgeReleaseFailure(wrong), false);
  await context.cleanups[0]!(); await context.cleanups[0]!();
  assert.equal(descriptor.release(), releasing);
  await assert.rejects(descriptor.release(), error => Object.is(error, reason));
  await assert.rejects(descriptor.write(0n, Uint8Array.of(1)), { code: "EBADF" });
  assert.equal(context.resource.releases, 1);
});
test("successful native release cannot acknowledge a writer failure", async () => {
  const context = owner(), reason = new FsError("ENOSPC");
  context.fs.write = async () => { throw reason; };
  const descriptor = await openCommandFile(context, "/output", { access: "write", flag: "wx" });
  await assert.rejects(descriptor.write(0n, Uint8Array.of(1)), error => error === reason);
  await descriptor.release();
  for (const error of [reason, undefined, null, false, 0, NaN]) assert.equal(descriptor.acknowledgeReleaseFailure(error), false);
  await context.cleanups[0]!();
});
test("pending native release cannot acknowledge and cleanup joins borrowed writes", async () => {
  const entered = deferred(), complete = deferred(), retired = deferred(), reason = new FsError("EIO");
  const context = owner({ reason, wait: retired.promise }), write = context.fs.write!;
  const bytes = Uint8Array.of(255, 0, 128);
  context.fs.write = async (...args) => { entered.resolve(); await complete.promise; assert.equal(args[3], bytes); return write(...args); };
  const descriptor = await openCommandFile(context, "/output", { access: "write", flag: "wx" });
  const writing = descriptor.write(0n, bytes);
  await entered.promise;
  const releasing = descriptor.release(), checked = assert.rejects(releasing, error => error === reason);
  let settled = false;
  const cleanup = Promise.resolve(context.cleanups[0]!()).finally(() => { settled = true; });
  const cleanupChecked = assert.rejects(cleanup, error => error === reason);
  assert.equal(descriptor.acknowledgeReleaseFailure(reason), false);
  assert.equal(context.resource.releases, 0);
  complete.resolve(); await writing;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(context.resource.releases, 1);
  assert.equal(descriptor.acknowledgeReleaseFailure(reason), false);
  retired.resolve(); await Promise.all([checked, cleanupChecked]);
  assert.equal(descriptor.acknowledgeReleaseFailure(reason), true);
  await context.cleanups[0]!();
  assert.deepEqual(await readFuseFile(context.memory, "/output"), bytes);
});
test("shared failure identity does not acknowledge another native descriptor or a rejected write", async () => {
  const reason = new FsError("EIO"), context = owner({ reason });
  context.fs.write = async () => { throw reason; };
  const first = await openCommandFile(context, "/first", { access: "write", flag: "wx" });
  const second = await openCommandFile(context, "/second", { access: "write", flag: "wx" });
  const writing = first.write(0n, Uint8Array.of(1));
  await assert.rejects(writing, error => error === reason);
  await assert.rejects(first.release(), error => error === reason);
  await assert.rejects(second.release(), error => error === reason);
  assert.equal(first.acknowledgeReleaseFailure(reason), true);
  await context.cleanups[0]!();
  await assert.rejects(Promise.resolve().then(() => context.cleanups[1]!()), error => error === reason);
  assert.equal(second.acknowledgeReleaseFailure(reason), true);
  await context.cleanups[1]!();
  await assert.rejects(writing, error => error === reason);
});
test("acknowledging a release cannot mask a subsequent acquisition failure", async () => {
  const reason = new FsError("EACCES"), context = owner({ reason });
  const descriptor = await openCommandFile(context, "/output", { access: "write", flag: "wx" });
  await assert.rejects(descriptor.release(), error => error === reason);
  assert.equal(descriptor.acknowledgeReleaseFailure(reason), true);
  context.fs.lookup = async () => { throw reason; };
  await assert.rejects(openCommandFile(context, "/denied", { access: "read", flag: "r" }), error => {
    assert.ok(error instanceof FsError);
    assert.equal(error.code, reason.code);
    assert.equal(error.path, "/denied");
    assert.equal(error.message, `${reason.message} '/denied'`);
    assert.equal(error.cause, reason);
    return true;
  });
  for (const cleanup of context.cleanups) await cleanup();
});
for (const origin of ["root", "open"] as const) for (const acknowledged of [false, true]) {
  test(`${origin} cancellation retains priority after acknowledgement=${acknowledged}`, async () => {
    const reason = new FsError("EIO"), context = owner({ reason }), local = new AbortController();
    const descriptor = await openCommandFile(context, "/output", { access: "write", flag: "wx", signal: local.signal });
    await assert.rejects(descriptor.release(), error => error === reason);
    if (acknowledged) assert.equal(descriptor.acknowledgeReleaseFailure(reason), true);
    (origin === "root" ? context.controller : local).abort(false);
    assert.equal(descriptor.acknowledgeReleaseFailure(false), false);
    assert.equal(descriptor.acknowledgeReleaseFailure(reason), acknowledged);
    await assert.rejects(Promise.resolve().then(() => context.cleanups[0]!()), error => error === false);
  });
}
for (const alias of [false, true]) test(`listener retirement failures cannot be acknowledged, aliases native failure=${alias}`, async t => {
  const reason = new FsError("EIO"), drainReason = alias ? reason : new Error("listener failure"), context = owner({ reason });
  const descriptor = await openCommandFile(context, "/output", { access: "write", flag: "wx" });
  const mock = t.mock.method(context.signal, "removeEventListener", () => { throw drainReason; });
  try {
    await assert.rejects(descriptor.release(), error => error === drainReason);
    assert.equal(descriptor.acknowledgeReleaseFailure(reason), true);
    await assert.rejects(Promise.resolve().then(() => context.cleanups[0]!()), error => error === drainReason);
  } finally { mock.mock.restore(); }
});
for (const failure of ["cancellation", "budget"] as const) test(`actual Shell ${failure} escapes acknowledgement`, async () => {
  const context = owner({ reason: new FsError("EIO") });
  const shell = new Shell({ fs: context.fs, limits: { maxOutputBytes: 2 } });
  shell.register({ name: "write", runtimeIdentity: commandRuntimeIdentity, async execute(command) {
    const descriptor = await openCommandFile(command, "/output", { access: "write", flag: "wx" });
    try {
      if (failure === "cancellation") context.controller.abort(false);
      else await descriptor.write(0n, Uint8Array.of(1, 2, 3));
    } finally { try { await descriptor.release(); } catch (reason) { descriptor.acknowledgeReleaseFailure(reason); } }
    return { exitCode: 1 };
  } });
  try {
    await assert.rejects(shell.exec("write", { signal: context.signal }), error => failure === "cancellation" ? error === false : error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.equal(context.resource.releases, 1);
    assert.deepEqual(await readFuseFile(context.memory, "/output"), new Uint8Array());
  } finally { await shell.dispose(); }
});
for (const maxOutputBytes of [2, 3]) test(`Shell recovery retains native write charges at limit ${maxOutputBytes}`, async () => {
  const context = owner({ reason: new FsError("EIO") }), shell = new Shell({ fs: context.fs, limits: { maxOutputBytes } });
  shell.register({ name: "write", runtimeIdentity: commandRuntimeIdentity, async execute(command) {
    const descriptor = await openCommandFile(command, "/output", { access: "write", flag: "wx" });
    await descriptor.write(0n, Uint8Array.of(255, 0));
    try { await descriptor.release(); } catch (reason) { assert.equal(descriptor.acknowledgeReleaseFailure(reason), true); }
    return { exitCode: 1 };
  } });
  shell.register({ name: "recovered", runtimeIdentity: commandRuntimeIdentity, async execute(command) {
    await command.stdout.write(Uint8Array.of(82)); return { exitCode: 0 };
  } });
  try {
    const execution = shell.exec("write || recovered");
    if (maxOutputBytes === 2) await assert.rejects(execution, error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    else { const result = await execution; assert.equal(result.exitCode, 0); assert.equal(result.stdout, "R"); }
    assert.equal(context.resource.releases, 1);
    assert.deepEqual(await readFuseFile(context.memory, "/output"), Uint8Array.of(255, 0));
  } finally { await shell.dispose(); }
});
