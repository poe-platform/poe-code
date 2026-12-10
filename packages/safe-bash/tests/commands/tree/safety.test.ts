import { mkdirFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setImmediate as yieldTurn } from "node:timers/promises";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";

import { treeCommands } from "../../../src/commands/tree/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../../src/shell/index.js";
import { run, seed, wrapped } from "./helpers.js";

function deferred<Value>() {
  let resolve!: (value: Value) => void, reject!: (error: unknown) => void;
  const promise = new Promise<Value>((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

test("the first traversal quantum admits queued cancellation before the elapsed deadline", async context => {
  context.mock.method(performance, "now", () => 0);
  const fs = createMemoryFuseFileSystem();
  for (let index = 0; index < 200; index++) await writeFuseFile(fs, `/file-${index}`, new Uint8Array());
  const controller = new AbortController();
  const timer = setImmediate(() => controller.abort(false));
  try {
    await assert.rejects(run([], {}, { fs, signal: controller.signal }), error => error === false);
  } finally { clearImmediate(timer); }
});

test("retained ancestor identity prevents recursion without display inode metadata", async () => {
  const backing = createMemoryFuseFileSystem();
  await symlinkFusePath(backing, "/", "/again");
  const core = backing;
  const cycle = wrapped(backing, { async lookup(...args: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...args);
    const attr = { ...entry.attr };
    delete attr.identityDomain; delete attr.dev; delete attr.ino;
    return { ...entry, attr };
  }, async getattr(...args: Parameters<typeof core.getattr>) {
    const stat = { ...await core.getattr(...args) };
    delete stat.identityDomain; delete stat.dev; delete stat.ino;
    return stat;
  } });
  const found = await run(["-l"], {}, { fs: cycle });
  assert.equal(found.exitCode, 0, found.stderr);
  assert.match(found.stdout, /again -> \/ {2}\[recursive, not followed\]/u);
});

test("distinct retained inodes are not equated by duplicate display metadata", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/child");
  const core = backing;
  const identityDomain = {};
  const distinct = wrapped(backing, { async lookup(...args: Parameters<typeof core.lookup>) {
    const entry = await core.lookup(...args);
    return { ...entry, attr: { ...entry.attr, identityDomain, dev: 1n, ino: 1n } };
  }, async getattr(...args: Parameters<typeof core.getattr>) {
    return { ...await core.getattr(...args), identityDomain, dev: 1n, ino: 1n };
  } });
  const result = await run([], {}, { fs: distinct });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /recursive/u);
  assert.match(result.stdout, /child/);
});

test("native alias comparison reports errors without inventing recursion", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/child");
  let comparisons = 0;
  const fs = wrapped(backing, { async sameInode() {
    comparisons++;
    throw new FsError("EACCES");
  } });
  const result = await run(["--noreport"], {}, { fs });
  assert.ok(comparisons > 0);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /permission denied/u);
  assert.doesNotMatch(result.stdout, /recursive/u);
});

test("unknown native identity does not equate distinct directories", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/child");
  let comparisons = 0;
  const fs = wrapped(backing, { async sameInode() { comparisons++; return undefined; } });
  const result = await run(["--noreport"], {}, { fs });
  assert.ok(comparisons > 0);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /child/u);
  assert.doesNotMatch(result.stdout, /recursive/u);
});

test("limits charge excluded entries, per-directory arrays, work, paths, metadata, arguments and bytes", async () => {
  const fs = createMemoryFuseFileSystem(); await seed(fs);
  for (const [limits, args, expected] of [
    [{ maxEntries: 2 }, ["-I", "*"], /entry limit/u],
    [{ maxDirectoryEntries: 2 }, ["-I", "*"], /directory entry limit/u],
    [{ maxSteps: 1 }, [], /work limit/u],
    [{ maxPathBytes: 3 }, [], /path\/name limit/u],
    [{ maxMetadataBytes: 4 }, [], /metadata limit/u],
    [{ maxArgumentBytes: 3 }, ["long"], /argument limit/u],
    [{ maxArguments: 1 }, ["-a", "-d"], /argument count limit/u],
    [{ maxOutputBytes: 1 }, [], /output limit/u],
  ] as const) await assert.rejects(run(args, { limits }, { fs }), expected);
  await assert.rejects(run(["-P", "*a*a*a*a*a*a*a*a*a*b"], { limits: { maxSteps: 100 } }, { fs }), /work limit/u);
});

test("invalid adapter entry names and duplicates never resolve outside listed directory", async () => {
  for (const name of ["../outside", "x/y", "", "\0"]) {
    const fs = wrapped(createMemoryFuseFileSystem(), { async readdir() { return { entries: [{ name: new TextEncoder().encode(name), type: "file", nextOffset: 1n }], eof: true }; } });
    const result = await run([], {}, { fs });
    assert.equal(result.exitCode, 1); assert.match(result.stderr, /input\/output error|invalid or duplicate/u);
  }
  const invalidUtf8 = wrapped(createMemoryFuseFileSystem(), { async readdir() { return { entries: [{ name: new Uint8Array([255]), type: "file", nextOffset: 1n }], eof: true }; } });
  assert.equal((await run([], {}, { fs: invalidUtf8 })).exitCode, 1);
  const fs = wrapped(createMemoryFuseFileSystem(), { async readdir() { return { entries: [1n, 2n].map(nextOffset => ({ name: new TextEncoder().encode("same"), type: "file" as const, nextOffset })), eof: true }; } });
  assert.equal((await run([], {}, { fs })).exitCode, 1);
});

test("stdout backpressure prevents advance; chunks remain owned; sink failures propagate exactly", async () => {
  const backing = createMemoryFuseFileSystem(); await seed(backing);
  let operations = 0;
  const fs = wrapped(backing, { async readdir(...args: Parameters<typeof backing.readdir>) { operations++; return backing.readdir(...args); } });
  const started = deferred<void>(), held = deferred<void>();
  const chunks: Uint8Array[] = [];
  const result = run([], {}, { fs, stdout: { async write(bytes) {
    chunks.push(bytes);
    if (chunks.length === 1) { started.resolve(); await held.promise; }
  } } });
  await started.promise;
  const observedOperations = operations;
  await yieldTurn(); assert.equal(operations, observedOperations); assert.equal(chunks.length, 1);
  held.resolve(); assert.equal((await result).exitCode, 0);
  assert.equal(Buffer.from(chunks[0]!).toString(), ".\n");
  const failure = new Error("owned broken sink");
  await assert.rejects(run([], {}, { fs, stdout: { async write() { throw failure; } } }), error => error === failure);
  await assert.rejects(run(["missing"], {}, { fs, stderr: { async write() { throw failure; } } }), error => error === failure);
});

for (const operation of ["getattr", "readdir", "lookup", "readlink", "sameInode"] as const) {
  test(`cancellation around ${operation} observes late rejection and forwards exact signal`, async () => {
    const backing = createMemoryFuseFileSystem(); await seed(backing);
    const controller = new AbortController();
    const reason = new FsError("ENOENT", { message: "errno-shaped abort must not be swallowed" });
    const started = deferred<void>(), held = deferred<never>();
    const overrides: Partial<FuseFileSystem> = {};
    Object.assign(overrides, { [operation]: async (...args: unknown[]) => {
      const options = args.at(-1) as { signal: AbortSignal };
      assert.equal(options.signal, controller.signal);
      started.resolve(); return held.promise;
    } });
    const fs = wrapped(backing, overrides);
    const result = run(["-l"], {}, { fs, signal: controller.signal });
    await started.promise; controller.abort(reason);
    await assert.rejects(result, error => error === reason);
    held.reject(new Error(`late ${operation} failure`));
    await yieldTurn();
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });
}

test("pre-aborted invocation and abort during stdout produce no fallback diagnostic", async () => {
  const controller = new AbortController(), reason = new FsError("EACCES");
  controller.abort(reason);
  await assert.rejects(run([], {}, { signal: controller.signal }), error => error === reason);
  const active = new AbortController(), started = deferred<void>(), held = deferred<void>();
  let errors = 0;
  const result = run([], {}, { signal: active.signal, stdout: { async write() { started.resolve(); await held.promise; } },
    stderr: { async write() { errors++; } } });
  await started.promise; active.abort(reason);
  await assert.rejects(result, error => error === reason);
  held.reject(new Error("late sink failure")); await yieldTurn();
  assert.equal(errors, 0);
});

test("actual Shell charges output through shared sinks across two tree invocations", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/fixture");
  const shell = new Shell({ fs: fs, cwd: "/fixture" }).use(treeCommands());
  try {
    assert.equal((await shell.exec("tree --noreport", { limits: { maxOutputBytes: 2 } })).stdout, ".\n");
    await assert.rejects(shell.exec("tree --noreport; tree --noreport", { limits: { maxOutputBytes: 3 } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    await assert.rejects(shell.exec("tree missing", { limits: { maxOutputBytes: 1 } }),
      error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  } finally { await shell.dispose(); }
});

test("actual Shell preserves errno-shaped abort while backend work rejects later", async () => {
  const backing = createMemoryFuseFileSystem(), started = deferred<void>(), held = deferred<never>();
  const controller = new AbortController(), reason = new FsError("ENOENT");
  const fs = wrapped(backing, { async readdir(_inode, _handle, _cookie, _count, options) {
    assert.ok(options?.signal); started.resolve(); return held.promise;
  } });
  const shell = new Shell({ fs: fs }).use(treeCommands());
  try {
    const result = shell.exec("tree", { signal: controller.signal });
    await started.promise; controller.abort(reason);
    const rejected = assert.rejects(result, error => error === reason);
    held.reject(new Error("late backend rejection after shell abort"));
    await rejected; await yieldTurn();
  } finally { await shell.dispose(); }
});

test("stdin and file content are unused, genuine ELOOP is an error, diagnostics are bounded", async () => {
  const backing = createMemoryFuseFileSystem(); await symlinkFusePath(backing, "loop", "/loop");
  const fs = wrapped(backing, { async read() { throw new Error("unexpected content read"); } });
  const result = await run(["-Ji"], {}, { fs, stdin: (async function* () { throw new Error("unexpected stdin read"); })() });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /too many symbolic links/u);
  assert.match(JSON.parse(result.stdout)[0].contents[0].error, /too many symbolic links/u);
  const hugeError = wrapped(backing, { async getattr() { throw new FsError("EIO", { message: "x".repeat(1000) }); } });
  await assert.rejects(run([], { limits: { maxPathBytes: 100 } }, { fs: hugeError }), /path\/name limit/u);
});
