import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { InvocationScope } from "../../src/shell/cleanup.js";
import { PathLookup } from "../../src/shell/path-lookup.js";
import { Shell } from "../../src/shell/index.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test("concurrent PATH candidates need one walk regardless of pipeline width", async context => {
  for (const stages of [1, 8, 32, 64]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    const lookup = context.mock.method(fs, "lookup");
    const forget = context.mock.method(fs, "forget");
    const shell = new Shell({ fs, cwd: "/work", env: {
      PATH: Array.from({ length: 32 }, (_, index) => `/work/d${index}`).join(":"),
    } });
    try {
      const result = await shell.exec(Array(stages).fill("command -v missing").join(" | "));
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", ""]);
      const candidates = lookup.mock.calls.filter(call => new TextDecoder().decode(call.arguments[1]).startsWith("d"));
      assert.equal(candidates.length, 32, `${stages} stages repeated PATH candidates`);
      assert.ok(lookup.mock.callCount() >= 65 && lookup.mock.callCount() <= 64 + stages, "only cwd overhead may scale with stages");
      assert.equal(forget.mock.callCount(), lookup.mock.callCount() - 32);
      context.diagnostic(`${stages} stages: ${lookup.mock.callCount()} lookups, ${forget.mock.callCount()} forgets`);
    } finally { await shell.dispose(); }
  }
});

for (const cancelled of [0, 1]) test(`cancelling waiter ${cancelled} leaves the other PATH waiter alive`, async context => {
  const fs = createMemoryFuseFileSystem();
  const paths = new PathLookup();
  const entered = deferred();
  const finish = deferred();
  const original = fs.lookup;
  let providerSignal: AbortSignal | undefined;
  const probe = context.mock.method(fs, "lookup", async (...args: Parameters<typeof original>) => {
    providerSignal = args[2]?.signal;
    entered.resolve();
    await finish.promise;
    return original(...args);
  });
  const controllers = [new AbortController(), new AbortController()];
  const waiting = controllers.map(controller => paths.isFile(fs, "/missing", controller.signal));
  await entered.promise;
  const reason = Object.freeze({ cancelled });
  const rejected = assert.rejects(waiting[cancelled]!, error => error === reason);
  controllers[cancelled]!.abort(reason);
  await rejected;
  assert.equal(providerSignal?.aborted, false);
  finish.resolve();
  assert.equal(await waiting[1 - cancelled], false);
  assert.equal(probe.mock.callCount(), 1);
});

test("failed shared PATH probes retire before retry", async context => {
  const fs = createMemoryFuseFileSystem();
  const paths = new PathLookup();
  const finish = deferred();
  const failure = new Error("provider failure");
  const original = fs.lookup;
  let fail = true;
  const probe = context.mock.method(fs, "lookup", async (...args: Parameters<typeof original>) => {
    if (fail) { await finish.promise; throw failure; }
    return original(...args);
  });
  const signal = new AbortController().signal;
  const first = paths.isFile(fs, "/missing", signal);
  const second = paths.isFile(fs, "/missing", signal);
  const rejected = [first, second].map(result => assert.rejects(result, error => error === failure));
  finish.resolve();
  await Promise.all(rejected);
  assert.equal(probe.mock.callCount(), 1);
  fail = false;
  assert.equal(await paths.isFile(fs, "/missing", signal), false);
  assert.equal(probe.mock.callCount(), 2);
});

test("concurrent PATH probes use their own filesystem", async () => {
  const first = createMemoryFuseFileSystem();
  const second = createMemoryFuseFileSystem();
  await writeFuseFile(second, "/tool", new Uint8Array());
  const paths = new PathLookup();
  const signal = new AbortController().signal;
  assert.deepEqual(await Promise.all([paths.isFile(first, "/tool", signal), paths.isFile(second, "/tool", signal)]), [false, true]);
});

for (const transition of ["invalidate", "suspend", "revision"] as const) test(`PATH ${transition} never joins or publishes stale work`, async context => {
  const fs = createMemoryFuseFileSystem();
  const paths = new PathLookup();
  const entered = deferred();
  const finish = deferred();
  const original = fs.lookup;
  let first = true;
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof original>) => {
    if (!first) return original(...args);
    first = false;
    try { return await original(...args); }
    catch (error) { entered.resolve(); await finish.promise; throw error; }
  });
  const signal = new AbortController().signal;
  if (transition === "revision") paths.suspendUntilClosed(new InvocationScope(), fs);
  const stale = paths.isFile(fs, "/tool", signal);
  await entered.promise;
  if (transition === "invalidate") paths.invalidateSync();
  else if (transition === "suspend") paths.beginSuspension();
  await writeFuseFile(fs, "/tool", new Uint8Array());
  assert.equal(await paths.isFile(fs, "/tool", signal), true);
  finish.resolve();
  assert.equal(await stale, false);
  if (transition === "suspend") paths.endSuspension();
  assert.equal(await paths.isFile(fs, "/tool", signal), true);
});

test("last PATH waiter cancels the walk and a new caller starts fresh", async context => {
  const fs = createMemoryFuseFileSystem();
  const paths = new PathLookup();
  const entered = deferred();
  const finish = deferred();
  const original = fs.lookup;
  let providerSignal: AbortSignal | undefined;
  const probe = context.mock.method(fs, "lookup", async (...args: Parameters<typeof original>) => {
    if (!providerSignal) {
      providerSignal = args[2]?.signal;
      entered.resolve();
      await finish.promise;
    }
    return original(...args);
  });
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "all waiters" });
  const pending = paths.isFile(fs, "/missing", controller.signal);
  await entered.promise;
  const rejected = assert.rejects(pending, error => error === reason);
  controller.abort(reason);
  await rejected;
  assert.equal(providerSignal?.aborted, true);
  assert.equal(providerSignal?.reason, reason);
  assert.equal(await paths.isFile(fs, "/missing", new AbortController().signal), false);
  finish.resolve();
  assert.equal(probe.mock.callCount(), 2);
});

test("suspended PATH probes run independently", async context => {
  const fs = createMemoryFuseFileSystem();
  const paths = new PathLookup();
  const probe = context.mock.method(fs, "lookup");
  const resume = paths.suspend();
  const signal = new AbortController().signal;
  assert.deepEqual(await Promise.all([paths.isFile(fs, "/missing", signal), paths.isFile(fs, "/missing", signal)]), [false, false]);
  assert.equal(probe.mock.callCount(), 2);
  resume();
});

for (const bound of ["entries", "bytes"]) test(`in-flight PATH reuse is bounded by ${bound}`, async context => {
  const fs = createMemoryFuseFileSystem();
  const paths = new PathLookup();
  const finish = deferred();
  const original = fs.lookup;
  const probe = context.mock.method(fs, "lookup", async (...args: Parameters<typeof original>) => {
    await finish.promise;
    return original(...args);
  });
  const candidates = bound === "entries"
    ? Array.from({ length: 257 }, (_, index) => `/missing${index}`)
    : Array.from({ length: 20 }, (_, index) => `${`/${"a".repeat(199)}`.repeat(20)}/${index}`);
  const signal = new AbortController().signal;
  const pending = [...candidates, candidates[0]!, candidates.at(-1)!].map(path => paths.isFile(fs, path, signal));
  finish.resolve();
  assert.ok((await Promise.all(pending)).every(value => value === false));
  assert.equal(probe.mock.callCount(), candidates.length + 1, "reuse admitted paths, probe overflow independently");
});

test("settling a retired PATH generation leaves its replacement shared", async context => {
  const fs = createMemoryFuseFileSystem();
  const paths = new PathLookup();
  const releases = [deferred(), deferred()];
  const entered = [deferred(), deferred()];
  const original = fs.lookup;
  let calls = 0;
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof original>) => {
    const index = calls++;
    entered[index]?.resolve();
    await releases[index]?.promise;
    return original(...args);
  });
  const signal = new AbortController().signal;
  const stale = paths.isFile(fs, "/missing", signal);
  await entered[0]!.promise;
  paths.invalidateSync();
  const current = paths.isFile(fs, "/missing", signal);
  await entered[1]!.promise;
  releases[0]!.resolve();
  assert.equal(await stale, false);
  const joined = paths.isFile(fs, "/missing", signal);
  releases[1]!.resolve();
  assert.deepEqual(await Promise.all([current, joined]), [false, false]);
  assert.equal(calls, 2);
});
