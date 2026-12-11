import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { input } from "./internal.js";
import { readDirectory } from "./commands/directory-admission.js";

test("file input reads the direct inode core and releases a retained file on early return", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", new Uint8Array(4 * 1024 * 1024 + 1).fill(7));
  const core = backing;
  let releases = 0;
  const cleanups: (() => void | Promise<void>)[] = [];
  const fs = { ...core,
    async getattr(...args: Parameters<typeof core.getattr>) { return { ...await core.getattr(...args), preferredIoBlockSize: 4194304n }; },
    async release(...args: Parameters<typeof core.release>) {
    releases++; await core.release(...args);
  } };
  const context: CommandContext = {
    fs, command: "test", args: [], cwd: "/", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  try {
    for await (const chunk of input(context, "file")) {
      assert.equal(chunk.length, 4 * 1024 * 1024);
      break;
    }
    for (const cleanup of cleanups) await cleanup();
    assert.equal(releases, 1);
    assert.equal((await collectBytes(input(context, "file"), { signal: context.signal })).length, 4 * 1024 * 1024 + 1);
    assert.deepEqual(await readDirectory(fs, "/"), [{ name: "file", type: "file" }]);
  } finally { await core.destroy(); }
});

for (const primary of [new Error("acquisition"), false, undefined]) test(`input reports acquisition cleanup without replacing ${String(primary)}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1));
  const core = backing;
  const cleanups: (() => void | Promise<void>)[] = [];
  let releases = 0;
  const context: CommandContext = {
    fs: { ...core,
      async getattr(...args: Parameters<typeof core.getattr>) {
        if (args[1] !== undefined) throw primary;
        return core.getattr(...args);
      },
      async release(...args: Parameters<typeof core.release>) {
        releases++; await core.release(...args); throw null;
      },
    },
    command: "test", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  try {
    await assert.rejects(collectBytes(input(context, "file"), { signal: context.signal }), reason => Object.is(reason, primary));
    const failures: unknown[] = [];
    for (const cleanup of cleanups) {
      try { await cleanup(); } catch (reason) { failures.push(reason); }
    }
    assert.deepEqual(failures, [null]);
    assert.equal(releases, 1);
  } finally { await core.destroy(); }
});

for (const cancellation of [false, true]) test(`input closes retained acquisitions on ${cancellation ? "cancellation" : "budget rejection"}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1, 2, 3));
  const core = backing;
  const controller = new AbortController();
  let releases = 0;
  let cleanup: (() => void | Promise<void>) | undefined;
  const fs = { ...core,
    async open(...args: Parameters<typeof core.open>) {
      assert.ok(cleanup, "cleanup must precede retained acquisition");
      const fh = await core.open(...args);
      if (cancellation) controller.abort("cancelled");
      return fh;
    },
    async release(...args: Parameters<typeof core.release>) { releases++; await core.release(...args); },
  };
  const context: CommandContext = {
    fs, command: "test", args: [], cwd: "/", env: {}, signal: controller.signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
    inputBudget: { maxBytes: 2, check(total) { if (total > 2) throw new FsError("EFBIG"); } },
    registerCleanup(callback) { cleanup = callback; },
  };
  try {
    await assert.rejects(collectBytes(input(context, "file"), { signal: context.signal }),
      reason => cancellation ? reason === "cancelled" : reason instanceof FsError && reason.code === "EFBIG");
    await cleanup?.();
    assert.equal(releases, 1);
  } finally { await core.destroy(); }
});

for (const oversized of [false, true]) test(`native input validates intrinsic byte extent: oversized=${oversized}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(1));
  const core = backing;
  let reads = 0, releases = 0;
  const chunk = new Uint8Array(oversized ? 65537 : 3).fill(7);
  Object.defineProperties(chunk, { length: { value: 0 }, byteLength: { value: 0 } });
  const context: CommandContext = {
    fs: { ...core,
      async read() { return reads++ === 0 ? chunk : new Uint8Array(); },
      async release(...args: Parameters<typeof core.release>) { releases++; await core.release(...args); },
    },
    command: "test", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  };
  try {
    const reading = collectBytes(input(context, "file"), { signal: context.signal });
    if (oversized) await assert.rejects(reading, { code: "EIO" });
    else assert.deepEqual(await reading, Uint8Array.of(7, 7, 7));
    assert.equal(releases, 1);
  } finally { await core.destroy(); }
});

test("file input keeps short reads until actual EOF", async () => {
  const backing = createMemoryFuseFileSystem();
  const bytes = Uint8Array.from({ length: 37 }, (_, index) => index);
  await writeFuseFile(backing, "/file", bytes);
  const sizes: number[] = [];
  const context: CommandContext = {
    fs: { ...backing, async read(ino, fh, offset, size, options) {
      sizes.push(size);
      return backing.read(ino, fh, offset, Math.min(size, 3), options);
    } },
    command: "test", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  };
  try {
    assert.deepEqual(await collectBytes(input(context, "file"), { signal: context.signal }), bytes);
    assert.equal(sizes.length, 14);
    assert.ok(sizes.every(size => size === 65536));
  } finally { await backing.destroy(); }
});

test("file input yields to timer cancellation after a bounded large read", async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", new Uint8Array(4 * 1024 * 1024 + 1));
  const controller = new AbortController(), reason = new Error("cancelled while reading");
  let reads = 0, releases = 0;
  const context: CommandContext = {
    fs: { ...backing,
      async getattr(...args) { return { ...await backing.getattr(...args), preferredIoBlockSize: 4194304n }; },
      async read(...args) { reads++; return backing.read(...args); },
      async release(...args) { releases++; await backing.release(...args); },
    },
    command: "test", args: [], cwd: "/", env: {}, signal: controller.signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  };
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await assert.rejects(collectBytes(input(context, "file"), { signal: context.signal }), error => error === reason);
    assert.equal(reads, 1);
    assert.equal(releases, 1);
  } finally { clearTimeout(timer); await backing.destroy(); }
});

for (const [hint, seekable, expected] of [
  [undefined, true, 65536], [4096n, true, 65536], [0n, true, 65536],
  [-1n, true, 65536], [4194304n, true, 4194304], [2n ** 64n, true, 8388608],
  [4194304n, false, 65536], [4194304n, undefined, 65536],
] as const) test(`file input bounds transfer hint ${hint} with seekable=${seekable}`, async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/file", Uint8Array.of(7));
  const sizes: number[] = [];
  const context: CommandContext = {
    fs: { ...backing,
      async getattr(...args) { return { ...await backing.getattr(...args), ...(hint === undefined ? {} : { preferredIoBlockSize: hint }) }; },
      async fileInfo() { if (seekable === undefined) throw new FsError("ENOTSUP"); return { seekable }; },
      async read(...args) { sizes.push(args[3]); return backing.read(...args); },
    },
    command: "test", args: [], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} },
  };
  try {
    assert.deepEqual(await collectBytes(input(context, "file"), { signal: context.signal }), Uint8Array.of(7));
    assert.deepEqual(sizes, [expected, expected]);
  } finally { await backing.destroy(); }
});
