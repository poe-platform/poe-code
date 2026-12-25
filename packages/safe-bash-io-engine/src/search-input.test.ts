import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { collectBytes, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { grepRequirements, requiredFileInput } from "./commands/search/requirements.js";

for (const file of ["file", new BytePath(Uint8Array.of(47, 255))]) test(`search input preserves paths and budgets: ${typeof file}`, async () => {
  const backing = createMemoryFuseFileSystem(), bytes = Uint8Array.of(1, 2, 3);
  await writeFuseFile(backing, "/file", bytes);
  let childReads = 0, opens = 0;
  const totals: number[] = [], cleanups: (() => void | Promise<void>)[] = [];
  const context: CommandContext = {
    fs: { ...backing,
      async lookup(parent, name, options) {
        return backing.lookup(parent, name.length === 1 && name[0] === 255 ? new TextEncoder().encode("file") : name, options);
      },
      async readChild(_parent, _name, maxBytes) { childReads++; assert.equal(maxBytes, 65536); return bytes; },
      async open(...args) { opens++; return backing.open(...args); },
      async openSnapshot(...args) { opens++; return backing.openSnapshot!(...args); },
    },
    command: "grep", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource("stdin"), stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
    inputBudget: { maxBytes: 10, check(total) { totals.push(total); } },
  };
  const read = (maxBytes: number) => collectBytes(requiredFileInput(context, grepRequirements, "file", file, maxBytes), { maxBytes: 10 });
  try {
    assert.deepEqual(await read(3), bytes);
    assert.equal(childReads, 1);
    assert.equal(opens, 0);
    assert.deepEqual(totals, [3]);
    await assert.rejects(read(2), { code: "EFBIG" });
    const failure = new FsError("EFBIG");
    const limited = { ...context, inputBudget: { maxBytes: 2, check() { throw failure; } } };
    await assert.rejects(collectBytes(requiredFileInput(limited, grepRequirements, "file", file, 10), { maxBytes: 10 }), error => error === failure);
    assert.equal(new TextDecoder().decode(await collectBytes(requiredFileInput(context, grepRequirements, "file", "-", 10), { maxBytes: 10 })), "stdin");
    for (const cleanup of cleanups) await cleanup();
  } finally { await backing.destroy(); }
});

test("search input streams oversized children and releases them on early return", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", new Uint8Array(65537).fill(7));
  let releases = 0, reads = 0;
  const cleanups: (() => void | Promise<void>)[] = [];
  const context: CommandContext = {
    fs: { ...backing,
      async readChild() { throw new FsError("EFBIG"); },
      async read(...args) { reads++; return backing.read(...args); },
      async release(...args) { releases++; return backing.release(...args); },
    },
    command: "grep", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  try {
    for await (const chunk of requiredFileInput(context, grepRequirements, "file", "file", Infinity)) {
      assert.equal(chunk.byteLength, 65536);
      break;
    }
    for (const cleanup of cleanups) await cleanup();
    assert.equal(reads, 1);
    assert.equal(releases, 1);
  } finally { await backing.destroy(); }
});

for (const scoped of [false, true]) test(`completed search input retires ${scoped ? "scoped" : "public"} stream cleanup`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/file", Uint8Array.of(7));
  const cleanups = new Set<() => void | Promise<void>>();
  const signals: AbortSignal[] = [];
  const context = {
    fs: { ...fs, async readChild(...args: Parameters<NonNullable<typeof fs.readChild>>) {
      signals.push(args[3]!.signal!);
      return Uint8Array.of(7);
    } },
    command: "grep", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource("stdin"), stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup(cleanup: () => void | Promise<void>) {
      assert.equal(scoped, false);
      cleanups.add(cleanup);
      return () => { assert.fail("public registration return must be ignored"); };
    },
    ...(scoped ? { registerScopeCleanup(cleanup: () => void | Promise<void>) {
      assert.equal(this, context);
      cleanups.add(cleanup);
      return () => { assert.equal(cleanups.delete(cleanup), true); };
    } } : {}),
  };
  for (let index = 0; index < 3; index++) {
    assert.deepEqual(await collectBytes(requiredFileInput(context, grepRequirements, "file", "file", 10), { maxBytes: 10 }), Uint8Array.of(7));
    assert.equal(cleanups.size, scoped ? 0 : index + 1);
  }
  assert.equal(new TextDecoder().decode(await collectBytes(requiredFileInput(context, grepRequirements, "file", "-", 10), { maxBytes: 10 })), "stdin");
  assert.equal(cleanups.size, scoped ? 0 : 3, "stdin must not register file cleanup");
  for (const cleanup of cleanups) await cleanup();
  assert.equal(signals.length, 3);
  assert.ok(signals.every(signal => !signal.aborted), "cleanup must not return an exhausted stream");
});

for (const outcome of ["early return", "read error", "abort", "byte limit", "missing"] as const) {
  test(`search input keeps scoped cleanup after ${outcome}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/file", new Uint8Array(65537).fill(7));
    const controller = new AbortController();
    const failure = new Error(outcome), cleanupFailure = new Error("release failed");
    const cleanups = new Set<() => void | Promise<void>>();
    let releases = 0;
    const context = {
      fs: { ...fs,
        async readChild() { throw new FsError("EFBIG"); },
        async read(...args: Parameters<typeof fs.read>) {
          if (outcome === "read error") throw failure;
          if (outcome === "abort") { controller.abort(failure); throw failure; }
          return fs.read(...args);
        },
        async release(...args: Parameters<typeof fs.release>) {
          releases++;
          await fs.release(...args);
          if (outcome === "read error") throw cleanupFailure;
        },
      },
      command: "grep", args: [], cwd: "/", env: {}, signal: controller.signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
      registerCleanup() { assert.fail("scoped registration must take precedence"); },
      registerScopeCleanup(cleanup: () => void | Promise<void>) {
        cleanups.add(cleanup);
        return () => { assert.fail("incomplete reads must keep cleanup registered"); };
      },
    };
    const stream = requiredFileInput(context, grepRequirements, "file", outcome === "missing" ? "/missing" : "/file", outcome === "byte limit" ? 2 : Infinity);
    if (outcome === "early return") {
      for await (const chunk of stream) {
        assert.equal(chunk.byteLength, 65536);
        break;
      }
    } else {
      await assert.rejects(collectBytes(stream, { maxBytes: 100000 }), error => outcome === "missing"
        ? (error as FsError).code === "ENOENT" : outcome === "byte limit"
          ? (error as FsError).code === "EFBIG" : error === failure);
    }
    assert.equal(cleanups.size, 1);
    for (const cleanup of cleanups) await cleanup();
    assert.equal(releases, outcome === "missing" ? 0 : 1);
  });
}
